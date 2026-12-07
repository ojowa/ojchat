import React from 'react';
import { View } from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useConversations } from '../hooks/useChat';
import { DiscoverScreen } from '../screens/main/DiscoverScreen';
import { MatchesScreen } from '../screens/main/MatchesScreen';
import { ChatsScreen } from '../screens/main/ChatsScreen';
import MomentsScreen from '../screens/main/MomentsScreen';
import { ProfileScreen } from '../screens/main/ProfileScreen';
import { useAppStore } from '../store';
import { colors } from '../theme/colors';
import type { MainTabParamList } from './types';

const Tab = createBottomTabNavigator<MainTabParamList>();

const TabIcon: React.FC<{
  name: 'compass' | 'heart' | 'chatbubbles' | 'sparkles' | 'person';
  focused: boolean;
  color: string;
}> = ({
  name,
  focused,
  color,
}) => (
  <View
    style={{
      alignItems: 'center',
      justifyContent: 'center',
      opacity: focused ? 1 : 0.75,
    }}
  >
    <Ionicons name={name} size={24} color={color} />
  </View>
);

export const MainTabNavigator: React.FC = () => {
  const totalUnread = useAppStore((s) => s.totalUnread);
  const insets = useSafeAreaInsets();

  // Keep the conversations query mounted so socket events can refresh the
  // server-authoritative unread counts even when the Chats tab is not visible.
  useConversations();
  return (
    <Tab.Navigator
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.gray500,
        tabBarStyle: {
          paddingBottom: Math.max(insets.bottom, 8),
          height: 60 + Math.max(insets.bottom - 8, 0),
        },
      }}
    >
      <Tab.Screen
        name="Discover"
        component={DiscoverScreen}
        options={{
          tabBarLabel: 'Discover',
          tabBarIcon: ({ focused, color }) => (
            <TabIcon name="compass" focused={focused} color={color} />
          ),
        }}
      />
      <Tab.Screen
        name="Matches"
        component={MatchesScreen}
        options={{
          tabBarLabel: 'Matches',
          tabBarIcon: ({ focused, color }) => (
            <TabIcon name="heart" focused={focused} color={color} />
          ),
        }}
      />
      <Tab.Screen
        name="Chats"
        component={ChatsScreen}
        options={{
          tabBarLabel: 'Chats',
          tabBarIcon: ({ focused, color }) => (
            <TabIcon name="chatbubbles" focused={focused} color={color} />
          ),
          tabBarBadge: totalUnread > 0 ? (totalUnread > 99 ? '99+' : totalUnread) : undefined,
        }}
      />
      <Tab.Screen
        name="Moments"
        component={MomentsScreen}
        options={{
          tabBarLabel: 'Moments',
          tabBarIcon: ({ focused, color }) => (
            <TabIcon name="sparkles" focused={focused} color={color} />
          ),
        }}
      />
      <Tab.Screen
        name="Profile"
        component={ProfileScreen}
        options={{
          tabBarLabel: 'Profile',
          tabBarIcon: ({ focused, color }) => (
            <TabIcon name="person" focused={focused} color={color} />
          ),
        }}
      />
    </Tab.Navigator>
  );
};
