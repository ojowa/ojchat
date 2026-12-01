import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { SOCKET_EVENTS } from '../constants/socketEvents';
import { LocalMessageRepository } from '../database/repositories/localMessageRepository';
import { chatApi, ConversationsResponse } from '../services/api/chatApi';
import { Message } from '../types/chat';
import { useAppStore } from '../store';
import SocketManager from '../socket/SocketManager';
import { logger } from '../utils/logger';

export function useConversations(page = 1) {
  const query = useQuery({
    queryKey: ['conversations', page],
    queryFn: () => chatApi.getConversations(page),
    staleTime: 30000,
  });
  const syncUnreadCounts = useAppStore((state) => state.syncUnreadCounts);
  const isAuthenticated = useAppStore((state) => state.isAuthenticated);

  useEffect(() => {
    const conversations = query.data?.conversations;
    if (!isAuthenticated || !conversations) return;

    syncUnreadCounts(
      Object.fromEntries(
        conversations.map((conversation) => [conversation.id, conversation.unreadCount || 0]),
      ),
    );
  }, [query.data?.conversations, syncUnreadCounts, isAuthenticated]);

  return query;
}

export function useMessages(conversationId: string | undefined, page = 1) {
  return useQuery({
    queryKey: ['messages', conversationId, page],
    queryFn: () => chatApi.getMessages(conversationId as string, page),
    enabled: !!conversationId,
    staleTime: 10000,
  });
}

export function useSendMessage() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      conversationId,
      content,
      type,
      duration,
    }: {
      conversationId: string;
      content: string;
      type?: string;
      duration?: number;
      /** Client-generated id so a failed send can be persisted and retried. */
      localId?: string;
      /** Required to satisfy local_conversations.other_user_id NOT NULL. */
      otherUserId?: string;
    }) => chatApi.sendMessage(conversationId, content, type, duration),
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: ['messages', variables.conversationId] });
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
    onError: async (error, variables) => {
      // Previously this mutation had no onError: a REST failure threw, nothing
      // was written anywhere, and the message vanished without a trace (audit
      // H6). Persist a failed local row so the conversation can render it and
      // offer a retry.
      const { conversationId, content, type, duration, localId, otherUserId } = variables;
      if (localId && otherUserId) {
        try {
          await LocalMessageRepository.upsertFailedOutgoing(
            {
              id: localId,
              conversationId,
              senderId: useAppStore.getState().user?.id ?? '',
              content,
              type: (type as Message['type']) ?? 'text',
              status: 'failed',
              duration,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
            otherUserId,
          );
        } catch (persistError) {
          logger.warn('Failed to persist an unsent message', {
            conversationId,
            message: persistError instanceof Error ? persistError.message : String(persistError),
          });
        }
      }
      logger.warn('Message send failed', {
        conversationId,
        message: error instanceof Error ? error.message : String(error),
      });
      queryClient.invalidateQueries({ queryKey: ['messages', conversationId] });
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
  });
}

export function useDeleteMessage(conversationId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (messageId: string) => {
      if (!conversationId) throw new Error('No conversation id');
      return chatApi.deleteMessage(conversationId, messageId);
    },
    onSuccess: () => {
      if (!conversationId) return;
      queryClient.invalidateQueries({ queryKey: ['messages', conversationId] });
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
  });
}

export function useReactToMessage(conversationId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ messageId, emoji }: { messageId: string; emoji: string }) => {
      if (!conversationId) throw new Error('No conversation id');
      return chatApi.reactToMessage(conversationId, messageId, emoji);
    },
    onSuccess: () => {
      if (!conversationId) return;
      queryClient.invalidateQueries({ queryKey: ['messages', conversationId] });
    },
  });
}

export function useMarkAsRead(conversationId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () => chatApi.markAsRead(conversationId),
    onMutate: () => {
      useAppStore.getState().markMessagesRead(conversationId);
      queryClient.setQueriesData<ConversationsResponse>(
        { queryKey: ['conversations'] },
        (current) => {
          if (!current) return current;
          return {
            ...current,
            conversations: current.conversations.map((conversation) =>
              conversation.id === conversationId
                ? { ...conversation, unreadCount: 0 }
                : conversation,
            ),
          };
        },
      );

      const currentUserId = useAppStore.getState().user?.id;
      if (currentUserId) {
        LocalMessageRepository.markConversationRead(conversationId, currentUserId).catch((error) =>
          logger.warn('Failed to persist read state', {
            conversationId,
            message: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
  });
}

export function useSearchMessages() {
  return useQuery({
    queryKey: ['messageSearch'],
    queryFn: ({ queryKey }) => chatApi.searchMessages(queryKey[1] as string),
    enabled: false,
  });
}

export function useTypingIndicator(conversationId: string | undefined) {
  const [typingUsers, setTypingUsers] = useState<string[]>([]);

  useEffect(() => {
    if (!conversationId) return;
    const socketManager = SocketManager.getInstance();
    if (!socketManager) return;

    const handleTypingStart = (data: { conversationId: string; userId: string }) => {
      if (data.conversationId === conversationId) {
        setTypingUsers((prev) => [...new Set([...prev, data.userId])]);
      }
    };

    const handleTypingStop = (data: { conversationId: string; userId: string }) => {
      if (data.conversationId === conversationId) {
        setTypingUsers((prev) => prev.filter((id) => id !== data.userId));
      }
    };

    const socket = (socketManager as any).chatSocket;
    if (socket) {
      socket.on(SOCKET_EVENTS.USER_TYPING, handleTypingStart);
      socket.on(SOCKET_EVENTS.USER_TYPING_STOP, handleTypingStop);
      return () => {
        socket.off(SOCKET_EVENTS.USER_TYPING, handleTypingStart);
        socket.off(SOCKET_EVENTS.USER_TYPING_STOP, handleTypingStop);
      };
    }
  }, [conversationId]);

  return typingUsers;
}
