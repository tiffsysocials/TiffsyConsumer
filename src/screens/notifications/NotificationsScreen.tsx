import React, { useState, useCallback } from 'react';
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StatusBar,
  ActivityIndicator,
  RefreshControl,
  StyleSheet,
  Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { StackScreenProps } from '@react-navigation/stack';
import { useFocusEffect } from '@react-navigation/native';
import { Swipeable } from 'react-native-gesture-handler';
import Ionicons from 'react-native-vector-icons/Ionicons';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { useNotifications } from '../../context/NotificationContext';
import { NotificationData } from '../../context/NotificationContext';
import { isPinnedNotification, NotificationType } from '../../constants/notificationTypes';
import NotificationDetailModal from '../../components/NotificationDetailModal';
import { SPACING, TOUCH_TARGETS } from '../../constants/spacing';
import { FONT_SIZES } from '../../constants/typography';

type Props = StackScreenProps<any, 'Notifications'>;

// 5 December 2026, 11:59:59.999 PM IST — matches the popup campaign expiry.
const DECEMBER_CLOSURE_END_AT = new Date('2026-12-05T18:29:59.999Z').getTime();

const NotificationsScreen: React.FC<Props> = ({ navigation }) => {
  const {
    notifications,
    isLoading,
    isRefreshing,
    hasMore,
    sundayNoticeRead,
    fetchNotifications,
    refreshNotifications,
    loadMoreNotifications,
    markAsRead,
    markAllAsRead,
    markSundayNoticeRead,
    deleteNotification,
  } = useNotifications();
  const [selectedNotification, setSelectedNotification] = useState<NotificationData | null>(null);
  const [showDetailModal, setShowDetailModal] = useState(false);

  // Fetch notifications on screen focus
  useFocusEffect(
    useCallback(() => {
      fetchNotifications(1);
      // Mark the static Sunday notice as read shortly after the user lands on
      // this screen — gives them a moment to see the unread dot before it clears.
      const timer = setTimeout(() => {
        if (!sundayNoticeRead) {
          markSundayNoticeRead();
        }
      }, 1500);
      return () => clearTimeout(timer);
    }, [fetchNotifications, sundayNoticeRead, markSundayNoticeRead])
  );

  // Handle pull to refresh
  const handleRefresh = useCallback(async () => {
    await refreshNotifications();
  }, [refreshNotifications]);

  // Handle load more
  const handleLoadMore = useCallback(() => {
    if (!isLoading && hasMore) {
      loadMoreNotifications();
    }
  }, [isLoading, hasMore, loadMoreNotifications]);

  // Handle notification tap
  const handleNotificationPress = useCallback(
    async (notification: NotificationData) => {
      setSelectedNotification(notification);
      setShowDetailModal(true);

      // Mark as read if unread
      if (!notification.isRead) {
        await markAsRead(notification._id);
      }
    },
    [markAsRead]
  );

  // Handle delete
  const handleDelete = useCallback(
    async (notificationId: string) => {
      Alert.alert(
        'Delete Notification',
        'Are you sure you want to delete this notification?',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Delete',
            style: 'destructive',
            onPress: async () => {
              await deleteNotification(notificationId);
            },
          },
        ]
      );
    },
    [deleteNotification]
  );

  // Handle mark all as read
  const handleMarkAllAsRead = useCallback(async () => {
    await markAllAsRead();
  }, [markAllAsRead]);

  // Format timestamp
  const formatTime = (timestamp: string) => {
    const date = new Date(timestamp);
    const now = new Date();
    const diff = now.getTime() - date.getTime();
    const minutes = Math.floor(diff / 60000);
    const hours = Math.floor(diff / 3600000);
    const days = Math.floor(diff / 86400000);

    if (minutes < 1) return 'Just now';
    if (minutes < 60) return `${minutes}m ago`;
    if (hours < 24) return `${hours}h ago`;
    if (days === 1) return 'Yesterday';
    if (days < 7) return `${days}d ago`;
    return date.toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  };

  // Get icon based on notification type
  const getNotificationIcon = (type: string) => {
    switch (type) {
      case 'MENU_UPDATE':
        return { iconName: 'chef-hat', iconType: 'MaterialCommunityIcons', color: '#3B82F6' };
      case 'ORDER_STATUS_CHANGE':
        return { iconName: 'package-variant', iconType: 'MaterialCommunityIcons', color: '#10B981' };
      case 'ORDER_UPDATE':
        return { iconName: 'package-variant', iconType: 'MaterialCommunityIcons', color: '#D97706' };
      case 'VOUCHER_EXPIRY_REMINDER':
        return { iconName: 'ticket', iconType: 'MaterialCommunityIcons', color: '#F59E0B' };
      case 'ADMIN_PUSH':
        return { iconName: 'notifications', iconType: 'Ionicons', color: '#8B5CF6' };
      case 'AUTO_ORDER_SUCCESS':
        return { iconName: 'autorenew', iconType: 'MaterialCommunityIcons', color: '#10B981' };
      case 'AUTO_ORDER_FAILED':
        return { iconName: 'autorenew', iconType: 'MaterialCommunityIcons', color: '#EF4444' };
      case 'AUTO_ORDER_PAYMENT_REQUIRED':
      case 'AUTO_ORDER_PAYMENT_EXPIRED':
        return { iconName: 'credit-card-clock', iconType: 'MaterialCommunityIcons', color: '#F59E0B' };
      case 'SCHEDULED_MEAL_CREATED':
      case 'SCHEDULED_MEAL_PLACED':
        return { iconName: 'calendar-check', iconType: 'MaterialCommunityIcons', color: '#6366F1' };
      case 'SCHEDULED_MEAL_CANCELLED':
        return { iconName: 'calendar-remove', iconType: 'MaterialCommunityIcons', color: '#EF4444' };
      case 'SCHEDULED_MEAL_ISSUE':
        return { iconName: 'calendar-alert', iconType: 'MaterialCommunityIcons', color: '#F59E0B' };
      default:
        return { iconName: 'notifications', iconType: 'Ionicons', color: '#FE8733' };
    }
  };

  // Render swipeable delete action
  const renderRightActions = (notificationId: string) => {
    return (
      <TouchableOpacity
        style={styles.deleteAction}
        onPress={() => handleDelete(notificationId)}
        activeOpacity={0.7}
      >
        <Text style={styles.deleteActionText}>Delete</Text>
      </TouchableOpacity>
    );
  };

  // Render notification item
  const renderNotificationItem = ({ item, pinned = false }: { item: NotificationData; pinned?: boolean }) => {
    const { iconName, iconType, color } = getNotificationIcon(item.type);
    const IconComponent = iconType === 'Ionicons' ? Ionicons : MaterialCommunityIcons;

    return (
      <Swipeable
        renderRightActions={() => renderRightActions(item._id)}
        overshootRight={false}
      >
        <TouchableOpacity
          style={[
            styles.notificationItem,
            !item.isRead && styles.unreadNotification,
            pinned && styles.pinnedNotification,
          ]}
          onPress={() => handleNotificationPress(item)}
          activeOpacity={0.7}
        >
          {/* Icon */}
          <View style={[styles.iconContainer, { backgroundColor: `${color}20` }]}>
            <IconComponent name={iconName} size={24} color={color} />
          </View>

          {/* Content */}
          <View style={styles.contentContainer}>
            {/* Title and Timestamp */}
            <View style={styles.headerRow}>
              <Text
                style={[
                  styles.title,
                  !item.isRead && styles.unreadTitle,
                ]}
                numberOfLines={1}
              >
                {item.title}
              </Text>
              {!item.isRead && <View style={styles.unreadDot} />}
            </View>

            {/* Body */}
            <Text style={styles.body} numberOfLines={2}>
              {item.body}
            </Text>

            {/* Timestamp */}
            <Text style={styles.timestamp}>{formatTime(item.createdAt)}</Text>
          </View>

          {/* Pin badge */}
          {pinned && (
            <View style={styles.pinBadge}>
              <Ionicons name="pin" size={12} color="#FD9E2F" />
            </View>
          )}
        </TouchableOpacity>
      </Swipeable>
    );
  };

  // Static, always-pinned notice that we don't serve on Sundays. This isn't a
  // server-side notification — it's a permanent informational card. It shows
  // as unread (bell badge +1, unread dot, white bg) until the user has seen it.
  const renderSundayClosedNotice = () => {
    const isUnread = !sundayNoticeRead;
    return (
      <TouchableOpacity
        activeOpacity={0.85}
        onPress={() => { if (isUnread) markSundayNoticeRead(); }}
        style={[
          styles.notificationItem,
          styles.pinnedNotification,
          styles.sundayNoticeItem,
          isUnread && styles.unreadNotification,
        ]}
      >
        <View style={[styles.iconContainer, { backgroundColor: '#FEE2E2' }]}>
          <MaterialCommunityIcons name="calendar-remove" size={24} color="#DC2626" />
        </View>
        <View style={styles.contentContainer}>
          <View style={styles.headerRow}>
            <Text style={[styles.title, isUnread && styles.unreadTitle]} numberOfLines={1}>
              Closed on Sundays
            </Text>
            {isUnread && <View style={styles.unreadDot} />}
          </View>
          <Text style={styles.body}>
            We don't deliver meals on Sundays. Auto-orders and scheduling are unavailable for Sundays — please pick another day.
          </Text>
        </View>
        <View style={styles.pinBadge}>
          <Ionicons name="pin" size={12} color="#FD9E2F" />
        </View>
      </TouchableOpacity>
    );
  };

  // Keep the temporary December closure announcement at the top of the
  // notification centre for the duration of the closure. This mirrors the
  // home-screen popup but is deliberately local/non-dismissible so it cannot
  // disappear from the list after being read or deleted.
  const renderDecemberClosureNotice = () => (
    <View
      style={[
        styles.notificationItem,
        styles.pinnedNotification,
        styles.closureNoticeItem,
      ]}
    >
      <View style={[styles.iconContainer, styles.closureNoticeIcon]}>
        <MaterialCommunityIcons name="silverware-fork-knife" size={24} color="#D97706" />
      </View>
      <View style={styles.contentContainer}>
        <View style={styles.headerRow}>
          <Text style={styles.title}>
            A Little Break, We’ll Be Back Soon! 💛
          </Text>
        </View>
        <Text style={styles.body}>
          The kitchen will remain closed from 1st to 5th December. We’ll be back serving your favourite meals from 6th December. We apologise for the inconvenience and appreciate your understanding. 🍱
        </Text>
      </View>
      <View style={styles.pinBadge}>
        <Ionicons name="pin" size={12} color="#FD9E2F" />
      </View>
    </View>
  );

  // Render pinned section header + items. The Sunday-closed notice is always shown,
  // so this section is never empty.
  const renderPinnedSection = (pinned: NotificationData[]) => {
    return (
      <View>
        <View style={styles.sectionHeader}>
          <Ionicons name="pin" size={14} color="#FD9E2F" />
          <Text style={styles.sectionHeaderText}>Pinned</Text>
        </View>
        {Date.now() <= DECEMBER_CLOSURE_END_AT && renderDecemberClosureNotice()}
        {renderSundayClosedNotice()}
        {pinned.map(item => (
          <View key={item._id}>
            {renderNotificationItem({ item, pinned: true })}
          </View>
        ))}
        <View style={styles.sectionDivider} />
        <View style={styles.sectionHeader}>
          <Ionicons name="notifications-outline" size={14} color="#9CA3AF" />
          <Text style={[styles.sectionHeaderText, { color: '#9CA3AF' }]}>All Notifications</Text>
        </View>
      </View>
    );
  };

  // Render footer loading indicator
  const renderFooter = () => {
    if (!hasMore || isLoading) return null;

    return (
      <View style={styles.footerLoader}>
        <ActivityIndicator size="small" color="#FE8733" />
      </View>
    );
  };

  const hasUnreadNotifications = !sundayNoticeRead || notifications.some((n) => !n.isRead);

  const sevenDaysAgo = new Date();
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

  const visibleNotifications = notifications.filter(n =>
    new Date(n.createdAt) > sevenDaysAgo
  );

  const pinnedNotifications = visibleNotifications.filter(n =>
    isPinnedNotification(n.type as NotificationType)
  );
  const regularNotifications = visibleNotifications.filter(n =>
    !isPinnedNotification(n.type as NotificationType)
  );

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <StatusBar barStyle="dark-content" backgroundColor="white" />

      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity
          style={styles.backButton}
          onPress={() => navigation.goBack()}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
        >
          <Ionicons name="arrow-back" size={20} color="white" />
        </TouchableOpacity>

        <Text style={styles.headerTitle}>Notifications</Text>

        {hasUnreadNotifications && (
          <TouchableOpacity
            style={styles.markAllButton}
            onPress={handleMarkAllAsRead}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          >
            <Text style={styles.markAllText}>Mark all read</Text>
          </TouchableOpacity>
        )}

        {!hasUnreadNotifications && <View style={styles.placeholder} />}
      </View>

      {/* Notifications List */}
      <FlatList
        data={regularNotifications}
        keyExtractor={(item) => item._id}
        renderItem={renderNotificationItem}
        ListHeaderComponent={() => renderPinnedSection(pinnedNotifications)}
        ListEmptyComponent={null}
        ListFooterComponent={renderFooter}
        onEndReached={handleLoadMore}
        onEndReachedThreshold={0.5}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={handleRefresh}
            colors={['#FE8733']}
            tintColor="#FE8733"
          />
        }
        contentContainerStyle={
          notifications.length === 0 ? styles.emptyList : styles.list
        }
      />

      {/* Notification Detail Modal */}
      {selectedNotification && (
        <NotificationDetailModal
          visible={showDetailModal}
          notification={selectedNotification}
          onClose={() => {
            setShowDetailModal(false);
            setSelectedNotification(null);
          }}
        />
      )}
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F9FAFB',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.lg,
    backgroundColor: 'white',
    borderBottomWidth: 1,
    borderBottomColor: '#E5E7EB',
  },
  backButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#FE8733',
    justifyContent: 'center',
    alignItems: 'center',
  },
  headerTitle: {
    fontSize: FONT_SIZES.lg,
    fontWeight: '600',
    color: '#1F2937',
    flex: 1,
    textAlign: 'left',
    marginLeft: SPACING.sm,
  },
  markAllButton: {
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs,
    minHeight: TOUCH_TARGETS.minimum,
    justifyContent: 'center',
  },
  markAllText: {
    fontSize: FONT_SIZES.base,
    fontWeight: '600',
    color: '#FE8733',
  },
  placeholder: {
    width: SPACING['4xl'] * 2,
  },
  list: {
    paddingVertical: SPACING.sm,
  },
  emptyList: {
    flexGrow: 1,
  },
  notificationItem: {
    flexDirection: 'row',
    padding: SPACING.lg,
    backgroundColor: '#F3F4F6',
    marginHorizontal: SPACING.md,
    marginVertical: SPACING.xs,
    borderRadius: SPACING.md,
    minHeight: TOUCH_TARGETS.large,
  },
  unreadNotification: {
    backgroundColor: 'white',
  },
  iconContainer: {
    width: SPACING['3xl'],
    height: SPACING['3xl'],
    borderRadius: SPACING['3xl'] / 2,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: SPACING.md,
  },
  contentContainer: {
    flex: 1,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: SPACING.xs,
  },
  title: {
    flex: 1,
    fontSize: FONT_SIZES.h4,
    fontWeight: '600',
    color: '#1F2937',
  },
  unreadTitle: {
    fontWeight: 'bold',
  },
  unreadDot: {
    width: SPACING.sm,
    height: SPACING.sm,
    borderRadius: SPACING.sm / 2,
    backgroundColor: '#3B82F6',
    marginLeft: SPACING.sm,
  },
  body: {
    fontSize: FONT_SIZES.base,
    color: '#6B7280',
    lineHeight: FONT_SIZES.base * 1.4,
    marginBottom: SPACING.xs,
  },
  timestamp: {
    fontSize: FONT_SIZES.xs,
    color: '#9CA3AF',
  },
  pinnedNotification: {
    borderLeftWidth: 3,
    borderLeftColor: '#FD9E2F',
  },
  sundayNoticeItem: {
    backgroundColor: '#FFF7ED',
    borderLeftColor: '#DC2626',
  },
  closureNoticeItem: {
    backgroundColor: '#FFFBEB',
    borderLeftColor: '#D97706',
  },
  closureNoticeIcon: {
    backgroundColor: '#FEF3C7',
  },
  pinBadge: {
    position: 'absolute',
    top: SPACING.sm,
    right: SPACING.sm,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.xs,
    paddingHorizontal: SPACING.lg,
    paddingTop: SPACING.md,
    paddingBottom: SPACING.xs,
  },
  sectionHeaderText: {
    fontSize: FONT_SIZES.xs,
    fontWeight: '600',
    color: '#FD9E2F',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  sectionDivider: {
    height: 1,
    backgroundColor: '#E5E7EB',
    marginHorizontal: SPACING.md,
    marginTop: SPACING.sm,
  },
  deleteAction: {
    backgroundColor: '#EF4444',
    justifyContent: 'center',
    alignItems: 'center',
    width: SPACING['4xl'] * 2,
    marginVertical: SPACING.xs,
    marginRight: SPACING.md,
    borderRadius: SPACING.md,
    minHeight: TOUCH_TARGETS.large,
  },
  deleteActionText: {
    color: 'white',
    fontSize: FONT_SIZES.base,
    fontWeight: '600',
  },
  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: SPACING['2xl'],
  },
  emptyIconContainer: {
    marginBottom: SPACING.lg,
  },
  emptyTitle: {
    fontSize: FONT_SIZES.h3,
    fontWeight: 'bold',
    color: '#1F2937',
    marginBottom: SPACING.sm,
    textAlign: 'center',
  },
  emptyMessage: {
    fontSize: FONT_SIZES.base,
    color: '#6B7280',
    textAlign: 'center',
    lineHeight: FONT_SIZES.base * 1.4,
  },
  footerLoader: {
    paddingVertical: SPACING.lg,
    alignItems: 'center',
  },
});

export default NotificationsScreen;
