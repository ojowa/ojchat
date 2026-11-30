import { Controller, Get, Post, Put, Delete, Body, Param, Query, Headers } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { ChatService } from './chat.service';
import { ConversationDto, MessageDto, MessageReactionDto } from './dto';

@ApiTags('Chat')
@ApiBearerAuth()
@Controller()
export class ChatController {
  constructor(private readonly chatService: ChatService) {}

  @Post('conversations')
  @ApiOperation({ summary: 'Create or find conversation' })
  createConversation(
    @Headers('x-user-id') userId: string,
    @Body() body: ConversationDto,
  ) {
    return this.chatService.createConversation(userId, body.otherUserId);
  }

  @Get('conversations')
  @ApiOperation({ summary: 'Get conversations' })
  getConversations(
    @Headers('x-user-id') userId: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.chatService.getConversations(
      userId,
      page ? parseInt(page, 10) : 1,
      limit ? parseInt(limit, 10) : 20,
    );
  }

  @Get('conversations/:id/messages')
  @ApiOperation({ summary: 'Get messages' })
  getMessages(
    @Headers('x-user-id') userId: string,
    @Param('id') conversationId: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.chatService.getMessages(
      userId,
      conversationId,
      page ? parseInt(page, 10) : 1,
      limit ? parseInt(limit, 10) : 50,
    );
  }

  @Post('conversations/:id/messages')
  @ApiOperation({ summary: 'Send message' })
  sendMessage(
    @Headers('x-user-id') userId: string,
    @Param('id') conversationId: string,
    @Body() body: MessageDto,
  ) {
    return this.chatService.sendMessage(userId, conversationId, body);
  }

  @Delete('conversations/:id/messages/:messageId')
  @ApiOperation({ summary: 'Delete message' })
  deleteMessage(
    @Headers('x-user-id') userId: string,
    @Param('id') conversationId: string,
    @Param('messageId') messageId: string,
  ) {
    return this.chatService.deleteMessage(userId, conversationId, messageId);
  }

  @Post('conversations/:id/messages/:messageId/reactions')
  @ApiOperation({ summary: 'React to message' })
  reactToMessage(
    @Headers('x-user-id') userId: string,
    @Param('id') conversationId: string,
    @Param('messageId') messageId: string,
    @Body() body: MessageReactionDto,
  ) {
    return this.chatService.reactToMessage(userId, conversationId, messageId, body);
  }

  @Put('conversations/:id/read')
  @ApiOperation({ summary: 'Mark as read' })
  markAsRead(@Headers('x-user-id') userId: string, @Param('id') conversationId: string) {
    return this.chatService.markAsRead(userId, conversationId);
  }

  @Post('conversations/:id/typing')
  @ApiOperation({ summary: 'Send typing indicator' })
  sendTyping(@Headers('x-user-id') userId: string, @Param('id') conversationId: string) {
    return this.chatService.sendTyping(userId, conversationId);
  }

  @Get('conversations/:id/typing')
  @ApiOperation({ summary: 'Get typing users' })
  getTypingUsers(@Param('id') conversationId: string) {
    return this.chatService.getTypingUsers(conversationId);
  }

  @Post('conversations/:id/messages/:messageId/read')
  @ApiOperation({ summary: 'Mark message as read' })
  markMessageAsRead(
    @Headers('x-user-id') userId: string,
    @Param('id') conversationId: string,
    @Param('messageId') messageId: string,
  ) {
    return this.chatService.markMessageAsRead(userId, conversationId, messageId);
  }

  @Get('messages/search')
  @ApiOperation({ summary: 'Search messages' })
  searchMessages(
    @Headers('x-user-id') userId: string,
    @Query('q') query: string,
    @Query('conversationId') conversationId?: string,
  ) {
    return this.chatService.searchMessages(userId, query, conversationId);
  }

  @Get('sync')
  @ApiOperation({ summary: 'Sync chat data' })
  getSync(@Headers('x-user-id') userId: string, @Query('since') since?: string) {
    return this.chatService.getSync(userId, since ? parseInt(since, 10) : 0);
  }
}
