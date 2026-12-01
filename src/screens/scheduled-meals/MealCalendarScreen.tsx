import React, { useState, useMemo, useCallback } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
  Animated,
  StatusBar,
  Modal,
  FlatList,
} from 'react-native';
import { useSafeAreaInsets, SafeAreaView } from 'react-native-safe-area-context';
import LinearGradient from 'react-native-linear-gradient';
import { Calendar, DateData } from 'react-native-calendars';
import { StackScreenProps } from '@react-navigation/stack';
import { useFocusEffect } from '@react-navigation/native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { MainTabParamList } from '../../types/navigation';
import { useSubscription } from '../../context/SubscriptionContext';
import { useAddress } from '../../context/AddressContext';
import { useAlert } from '../../context/AlertContext';
import apiService, {
  AutoOrderScheduleDay,
  ScheduledMealSlot,
  ScheduledMealListItem,
} from '../../services/api.service';
import { formatShortDate, isPastDate } from '../../utils/autoOrderUtils';
import { SPACING, TOUCH_TARGETS } from '../../constants/spacing';
import { FONT_SIZES } from '../../constants/typography';

type Props = StackScreenProps<MainTabParamList, 'MealCalendar'>;

interface MergedSlotData {
  slotStatus: ScheduledMealSlot['status'] | null;
  autoOrderScheduled: boolean;
  autoOrderSkipped: boolean;
  scheduledMeal: ScheduledMealListItem | null;
  reason: string | null;
}

interface MergedDayData {
  date: string;
  dayName: string;
  lunch: MergedSlotData;
  dinner: MergedSlotData;
}

const createEmptySlot = (): MergedSlotData => ({
  slotStatus: null,
  autoOrderScheduled: false,
  autoOrderSkipped: false,
  scheduledMeal: null,
  reason: null,
});

const MealCalendarScreen: React.FC<Props> = ({ navigation, route }) => {
  const insets = useSafeAreaInsets();
  const { skipMeal, unskipMeal, getScheduleForAddress, autoOrderConfigs } = useSubscription();
  const { addresses, selectedAddressId } = useAddress();
  const { showAlert } = useAlert();

  // Local date string (YYYY-MM-DD) to avoid UTC timezone mismatch
  const today = new Date();
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

  // Sundays are non-serving days. Pre-compute the next ~90 days of Sundays
  // so they can be rendered as disabled in the calendar.
  const sundayDates = useMemo(() => {
    const out: string[] = [];
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    for (let i = 0; i < 90; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      if (d.getDay() === 0) {
        out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
      }
    }
    return out;
  }, []);

  const isSunday = useCallback((dateStr: string): boolean => {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(y, m - 1, d).getDay() === 0;
  }, []);

  const [selectedDate, setSelectedDate] = useState<string | null>(route.params?.scheduledDate ?? null);
  const [mergedData, setMergedData] = useState<Map<string, MergedDayData>>(new Map());
  const [isLoading, setIsLoading] = useState(true);
  const [isActionLoading, setIsActionLoading] = useState(false);
  const [panelHeight] = useState(new Animated.Value(0));
  const [currentAddressId, setCurrentAddressId] = useState<string | null>(null);
  const [showAddressPicker, setShowAddressPicker] = useState(false);
  // Multi-select state for bulk scheduling
  const [selectedSlots, setSelectedSlots] = useState<Set<string>>(new Set());

  // Dates where BOTH lunch and dinner are kitchen_closed (a full-day, one-off
  // closure like a holiday) — these should behave exactly like Sundays: not
  // selectable, with the kitchen's own closure message on tap.
  const fullyClosedDates = useMemo(() => {
    const out = new Map<string, string>();
    mergedData.forEach((day, dateKey) => {
      if (day.lunch.slotStatus === 'kitchen_closed' && day.dinner.slotStatus === 'kitchen_closed') {
        out.set(dateKey, day.lunch.reason || day.dinner.reason || 'The kitchen is closed on this date.');
      }
    });
    return out;
  }, [mergedData]);
  // Key format: "2026-02-24_LUNCH", "2026-02-24_DINNER"

  // Partial-skip quantity picker (multi-thali setups). Holds the meal window +
  // the address's thali count; `skipQty` is how many thalis to skip (1..maxThali,
  // where maxThali means skip the whole meal).
  const [skipPicker, setSkipPicker] = useState<{ mealWindow: 'LUNCH' | 'DINNER'; maxThali: number } | null>(null);
  const [skipQty, setSkipQty] = useState(1);

  const getDefaultAddressId = useCallback((): string | null => {
    if (selectedAddressId) return selectedAddressId;
    const defaultAddr = addresses.find(a => a.isMain);
    if (defaultAddr) return defaultAddr.id;
    if (addresses.length > 0) return addresses[0].id;
    return null;
  }, [addresses, selectedAddressId]);

  // Use a ref to track current address to avoid stale closures
  const addressRef = React.useRef<string | null>(null);
  // Refocusing refreshes silently once data has loaded for this address;
  // switching address still shows a real spinner (stale calendar would be
  // misleading). Refs on purpose — state would re-run the focus effect.
  const hasLoadedOnceRef = React.useRef(false);
  const lastLoadedAddressIdRef = React.useRef<string | null>(null);

  const fetchAndMergeData = useCallback(async (addressId: string) => {
    addressRef.current = addressId;
    if (!hasLoadedOnceRef.current || lastLoadedAddressIdRef.current !== addressId) {
      setIsLoading(true);
    }
    try {
      const [slotsResponse, scheduleResponse, mealsResponse] = await Promise.all([
        apiService.getScheduledMealSlots(addressId),
        getScheduleForAddress(addressId).catch(() => null),
        apiService.getMyScheduledMeals({ limit: 50, deliveryAddressId: addressId }).catch(() => null),
      ]);

      // If address changed while fetching, discard stale results
      if (addressRef.current !== addressId) return;

      const merged = new Map<string, MergedDayData>();

      // Helper to compute day name locally from date string (avoids API timezone bugs)
      const getDayName = (dateStr: string): string => {
        const [y, m, d] = dateStr.split('-').map(Number);
        const date = new Date(y, m - 1, d);
        return date.toLocaleDateString('en-US', { weekday: 'long' });
      };

      // Step 1: Populate from slots (30-day coverage)
      if (slotsResponse.success) {
        slotsResponse.data.slots.forEach((slot: ScheduledMealSlot) => {
          const key = slot.date;
          if (!merged.has(key)) {
            merged.set(key, {
              date: slot.date,
              dayName: getDayName(slot.date),
              lunch: createEmptySlot(),
              dinner: createEmptySlot(),
            });
          }
          const day = merged.get(key)!;
          const mealSlot = slot.mealWindow === 'LUNCH' ? day.lunch : day.dinner;
          mealSlot.slotStatus = slot.status;
          mealSlot.reason = slot.reason;
        });
      }

      // Step 2: Overlay auto-order schedule (14-day coverage)
      // Only overlay if auto-ordering is enabled and not paused (globally or per-address)
      const autoOrderData = scheduleResponse?.data;
      const isAutoOrderActive = autoOrderData?.autoOrderingEnabled
        && !autoOrderData?.isPaused
        && autoOrderData?.configEnabled !== false
        && !autoOrderData?.configIsPaused;
      if (scheduleResponse?.success && autoOrderData?.schedule && isAutoOrderActive) {
        scheduleResponse.data.schedule.forEach((schedDay: AutoOrderScheduleDay) => {
          const key = schedDay.date;
          if (!merged.has(key)) {
            merged.set(key, {
              date: schedDay.date,
              dayName: getDayName(schedDay.date),
              lunch: createEmptySlot(),
              dinner: createEmptySlot(),
            });
          }
          const day = merged.get(key)!;
          day.lunch.autoOrderScheduled = schedDay.lunch?.scheduled ?? false;
          day.lunch.autoOrderSkipped = schedDay.lunch?.skipped ?? false;
          day.dinner.autoOrderScheduled = schedDay.dinner?.scheduled ?? false;
          day.dinner.autoOrderSkipped = schedDay.dinner?.skipped ?? false;
        });
      }

      // Step 3: Overlay scheduled meal details (filter by address)
      if (mealsResponse?.success && mealsResponse.data?.meals) {
        const addressMeals = mealsResponse.data.meals.filter(
          (meal: ScheduledMealListItem) => !meal.deliveryAddressId || meal.deliveryAddressId === addressId
        );
        addressMeals.forEach((meal: ScheduledMealListItem) => {
          const mealDate = meal.scheduledFor.split('T')[0];
          const day = merged.get(mealDate);
          if (day) {
            const slot = meal.mealWindow === 'LUNCH' ? day.lunch : day.dinner;
            slot.scheduledMeal = meal;
          }
        });
      }

      setMergedData(merged);
      hasLoadedOnceRef.current = true;
      lastLoadedAddressIdRef.current = addressId;
    } catch (err: any) {
      if (addressRef.current === addressId) {
        showAlert('Error', 'Failed to load meal calendar', undefined, 'error');
      }
    } finally {
      if (addressRef.current === addressId) {
        setIsLoading(false);
      }
    }
  }, [getScheduleForAddress, showAlert]);

  // Initial load + re-focus: resolve default address and fetch
  useFocusEffect(
    useCallback(() => {
      const addressId = currentAddressId || getDefaultAddressId();
      if (addressId) {
        if (!currentAddressId) {
          setCurrentAddressId(addressId);
        }
        fetchAndMergeData(addressId);
      } else {
        setIsLoading(false);
      }
      // Only depend on getDefaultAddressId and fetchAndMergeData, NOT currentAddressId
      // Address changes are handled by handleAddressChange, not by re-running this effect
    }, [getDefaultAddressId, fetchAndMergeData]) // eslint-disable-line react-hooks/exhaustive-deps
  );

  const handleAddressChange = useCallback((addressId: string) => {
    setCurrentAddressId(addressId);
    setShowAddressPicker(false);
    setSelectedDate(null);
    setSelectedSlots(new Set());
    fetchAndMergeData(addressId);
  }, [fetchAndMergeData]);

  // Calendar multi-dot marking
  const markedDates = useMemo(() => {
    const marked: Record<string, any> = {};

    mergedData.forEach((day, dateKey) => {
      const dots: Array<{ key: string; color: string }> = [];

      // Helper to determine dot for a slot
      const addSlotDot = (slot: MergedSlotData, prefix: string) => {
        // Skipped auto-order (red) — highest priority
        if (slot.autoOrderSkipped) {
          dots.push({ key: `${prefix}-skip`, color: '#EF4444' });
          return;
        }
        // Auto-order active: from schedule API or from slot status (green)
        if (slot.autoOrderScheduled || slot.slotStatus === 'auto_order_active') {
          dots.push({ key: `${prefix}-auto`, color: '#10B981' });
          return;
        }
        // Manually scheduled or already ordered (blue)
        if (slot.slotStatus === 'already_scheduled' || slot.slotStatus === 'already_ordered') {
          dots.push({ key: `${prefix}-sched`, color: '#3B82F6' });
          return;
        }
        // Available (gray)
        if (slot.slotStatus === 'available') {
          dots.push({ key: `${prefix}-avail`, color: '#D1D5DB' });
        }
      };

      addSlotDot(day.lunch, 'lunch');
      addSlotDot(day.dinner, 'dinner');

      if (dots.length > 0) {
        marked[dateKey] = { dots, marked: true };
      }
    });

    // Add orange dots for selected slots
    selectedSlots.forEach(slotKey => {
      const [date] = slotKey.split('_');
      if (!marked[date]) marked[date] = { dots: [], marked: true };
      if (!marked[date].dots?.some((d: any) => d.key === 'selected')) {
        marked[date].dots = [...(marked[date].dots || []), { key: 'selected', color: '#FE8733' }];
      }
    });

    // Override Sundays as non-serving days — replaces any other dots and blocks taps.
    sundayDates.forEach(date => {
      marked[date] = {
        disabled: true,
        disableTouchEvent: true,
        dots: [{ key: 'unavailable', color: '#EF4444' }],
        marked: true,
      };
    });

    // Override one-off full-day closures (holidays) the same way as Sundays.
    fullyClosedDates.forEach((_reason, date) => {
      marked[date] = {
        disabled: true,
        disableTouchEvent: true,
        dots: [{ key: 'unavailable', color: '#EF4444' }],
        marked: true,
      };
    });

    // Highlight selected date (only if it's selectable — closed dates stay disabled)
    if (selectedDate && !isSunday(selectedDate) && !fullyClosedDates.has(selectedDate)) {
      marked[selectedDate] = {
        ...marked[selectedDate],
        selected: true,
        selectedColor: '#FE8733',
      };
    }

    return marked;
  }, [mergedData, selectedDate, selectedSlots, sundayDates, isSunday, fullyClosedDates]);

  // Handle date tap
  const handleDatePress = useCallback((day: DateData) => {
    const dateStr = day.dateString;
    // Sundays are non-serving — disableTouchEvent should block this, but guard anyway.
    if (isSunday(dateStr)) {
      showAlert('Closed on Sundays', 'We don\'t deliver on Sundays. Please pick another day.', undefined, 'warning');
      return;
    }
    // One-off full-day closures (holidays) — same guard, with the kitchen's own message.
    if (fullyClosedDates.has(dateStr)) {
      showAlert('Kitchen Closed', fullyClosedDates.get(dateStr)!, undefined, 'warning');
      return;
    }
    setSelectedDate(dateStr);

    Animated.spring(panelHeight, {
      toValue: 1,
      useNativeDriver: false,
      tension: 50,
      friction: 7,
    }).start();
  }, [panelHeight, isSunday, showAlert, fullyClosedDates]);

  const closePanel = useCallback(() => {
    Animated.spring(panelHeight, {
      toValue: 0,
      useNativeDriver: false,
    }).start();
    setSelectedDate(null);
  }, [panelHeight]);

  // Perform the actual skip (full or partial via skipQuantity)
  const doSkipMeal = useCallback(async (mealWindow: 'LUNCH' | 'DINNER', skipQuantity?: number) => {
    if (!selectedDate || !currentAddressId) return;
    setIsActionLoading(true);
    try {
      await skipMeal({ addressId: currentAddressId, date: selectedDate, mealWindow, skipQuantity });
      const label = skipQuantity
        ? `Reduced ${mealWindow} on ${formatShortDate(selectedDate)} by ${skipQuantity} thali${skipQuantity > 1 ? 's' : ''}`
        : `${mealWindow} on ${formatShortDate(selectedDate)} has been skipped`;
      showAlert(skipQuantity ? 'Updated' : 'Skipped', label, undefined, 'success');
      fetchAndMergeData(currentAddressId);
    } catch (err: any) {
      showAlert('Error', err.message || 'Failed to skip meal', undefined, 'error');
    } finally {
      setIsActionLoading(false);
    }
  }, [selectedDate, currentAddressId, skipMeal, showAlert, fetchAndMergeData]);

  // Thalis auto-ordered for the current address — max across its setups (a user
  // can have more than one setup on the same address). Drives the skip picker.
  const thaliQtyForAddress = useCallback((): number => {
    const matching = (autoOrderConfigs || []).filter(c => c.addressId === currentAddressId);
    const max = matching.reduce((m, c) => Math.max(m, c.thaliQuantity || 1), 0);
    return max > 0 ? max : 1;
  }, [autoOrderConfigs, currentAddressId]);

  // Skip auto-order meal. Single-thali → skip immediately. Multi-thali → open a
  // quantity picker so the user can reduce by any amount (or skip the whole meal).
  const handleSkipMeal = useCallback((mealWindow: 'LUNCH' | 'DINNER') => {
    const maxThali = thaliQtyForAddress();
    if (maxThali > 1) {
      setSkipQty(1);
      setSkipPicker({ mealWindow, maxThali });
      return;
    }
    doSkipMeal(mealWindow);
  }, [thaliQtyForAddress, doSkipMeal]);

  // Confirm the picker. Skipping the full count is a "skip all" (skipQuantity
  // undefined → backend full-skips + refunds add-ons); fewer is a partial skip
  // that trims the order's thali count (add-ons kept).
  const confirmSkipQuantity = useCallback(() => {
    if (!skipPicker) return;
    const { mealWindow, maxThali } = skipPicker;
    const qty = Math.min(Math.max(1, skipQty), maxThali);
    setSkipPicker(null);
    doSkipMeal(mealWindow, qty >= maxThali ? undefined : qty);
  }, [skipPicker, skipQty, doSkipMeal]);

  // Unskip auto-order meal
  const handleUnskipMeal = useCallback(async (mealWindow: 'LUNCH' | 'DINNER') => {
    if (!selectedDate || !currentAddressId) return;
    setIsActionLoading(true);
    try {
      await unskipMeal({ addressId: currentAddressId, date: selectedDate, mealWindow });
      showAlert('Restored', `${mealWindow} on ${formatShortDate(selectedDate)} has been restored`, undefined, 'success');
      fetchAndMergeData(currentAddressId);
    } catch (err: any) {
      showAlert('Error', err.message || 'Failed to restore meal', undefined, 'error');
    } finally {
      setIsActionLoading(false);
    }
  }, [selectedDate, currentAddressId, unskipMeal, showAlert, fetchAndMergeData]);

  // Multi-select: toggle a slot for bulk scheduling
  const toggleSlotSelection = useCallback((slotKey: string) => {
    setSelectedSlots(prev => {
      const next = new Set(prev);
      if (next.has(slotKey)) next.delete(slotKey);
      else next.add(slotKey);
      return next;
    });
  }, []);

  // Navigate to bulk pricing screen with selected slots
  const handleContinueToPricing = useCallback(() => {
    if (!currentAddressId || selectedSlots.size === 0) return;

    const slots = Array.from(selectedSlots).map(key => {
      const [date, mealWindow] = key.split('_');
      return { date, mealWindow: mealWindow as 'LUNCH' | 'DINNER' };
    }).sort((a, b) => a.date.localeCompare(b.date) || a.mealWindow.localeCompare(b.mealWindow));

    navigation.navigate('BulkSchedulePricing', {
      deliveryAddressId: currentAddressId,
      selectedSlots: slots,
    });
  }, [currentAddressId, selectedSlots, navigation]);

  // Render a slot card in the bottom panel
  const renderSlotCard = (mealWindow: 'LUNCH' | 'DINNER') => {
    if (!selectedDate) return null;

    // Sundays are non-serving — render once (for LUNCH only) to avoid duplication.
    if (isSunday(selectedDate)) {
      if (mealWindow !== 'LUNCH') return null;
      return (
        <View style={{
          backgroundColor: '#FEF2F2',
          borderRadius: 14,
          borderWidth: 1,
          borderColor: '#FECACA',
          padding: SPACING.lg,
          marginBottom: SPACING.md,
          alignItems: 'center',
        }}>
          <MaterialCommunityIcons name="close-circle-outline" size={28} color="#DC2626" style={{ marginBottom: SPACING.sm }} />
          <Text style={{ fontSize: FONT_SIZES.base, fontWeight: '700', color: '#DC2626', marginBottom: 4 }}>
            Not Delivering on Sundays
          </Text>
          <Text style={{ fontSize: FONT_SIZES.xs, color: '#991B1B', textAlign: 'center' }}>
            Please pick another day to schedule a meal.
          </Text>
        </View>
      );
    }

    const dayData = mergedData.get(selectedDate);
    if (!dayData) return null;

    const slot = mealWindow === 'LUNCH' ? dayData.lunch : dayData.dinner;
    const icon = mealWindow === 'LUNCH' ? 'white-balance-sunny' : 'moon-waning-crescent';
    const iconColor = mealWindow === 'LUNCH' ? '#F59E0B' : '#6366F1';
    const label = mealWindow === 'LUNCH' ? 'Lunch' : 'Dinner';
    const past = isPastDate(selectedDate);

    // Auto-order active
    if (slot.autoOrderScheduled && !slot.autoOrderSkipped) {
      return (
        <View style={{
          backgroundColor: '#F0FDF4',
          borderRadius: 14,
          borderWidth: 1,
          borderColor: '#BBF7D0',
          padding: SPACING.lg,
          marginBottom: SPACING.md,
        }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: SPACING.sm }}>
            <MaterialCommunityIcons name={icon} size={22} color={iconColor} style={{ marginRight: SPACING.sm }} />
            <Text style={{ fontSize: FONT_SIZES.base, fontWeight: '700', color: '#1F2937', flex: 1 }}>{label}</Text>
            <View style={{ backgroundColor: '#D1FAE5', borderRadius: 8, paddingHorizontal: SPACING.sm, paddingVertical: 2 }}>
              <Text style={{ fontSize: FONT_SIZES.xs, fontWeight: '600', color: '#047857' }}>Auto-Order</Text>
            </View>
          </View>
          <Text style={{ fontSize: FONT_SIZES.sm, color: '#047857', marginBottom: SPACING.sm }}>
            Your meal will be auto-ordered for this slot
          </Text>
          {!past && (
            <TouchableOpacity
              onPress={() => handleSkipMeal(mealWindow)}
              disabled={isActionLoading}
              style={{
                borderWidth: 1,
                borderColor: '#FCA5A5',
                borderRadius: 10,
                paddingVertical: SPACING.sm,
                alignItems: 'center',
                backgroundColor: '#FFF5F5',
              }}
            >
              {isActionLoading ? (
                <ActivityIndicator size="small" color="#DC2626" />
              ) : (
                <Text style={{ fontSize: FONT_SIZES.sm, fontWeight: '600', color: '#DC2626' }}>Skip This Meal</Text>
              )}
            </TouchableOpacity>
          )}
        </View>
      );
    }

    // Auto-order skipped
    if (slot.autoOrderSkipped) {
      return (
        <View style={{
          backgroundColor: '#FEF2F2',
          borderRadius: 14,
          borderWidth: 1,
          borderColor: '#FECACA',
          padding: SPACING.lg,
          marginBottom: SPACING.md,
        }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: SPACING.sm }}>
            <MaterialCommunityIcons name={icon} size={22} color={iconColor} style={{ marginRight: SPACING.sm }} />
            <Text style={{ fontSize: FONT_SIZES.base, fontWeight: '700', color: '#1F2937', flex: 1 }}>{label}</Text>
            <View style={{ backgroundColor: '#FEE2E2', borderRadius: 8, paddingHorizontal: SPACING.sm, paddingVertical: 2 }}>
              <Text style={{ fontSize: FONT_SIZES.xs, fontWeight: '600', color: '#DC2626' }}>Skipped</Text>
            </View>
          </View>
          <Text style={{ fontSize: FONT_SIZES.sm, color: '#DC2626', marginBottom: SPACING.sm }}>
            This auto-order meal has been skipped
          </Text>
          {!past && (
            <TouchableOpacity
              onPress={() => handleUnskipMeal(mealWindow)}
              disabled={isActionLoading}
              style={{
                borderRadius: 10,
                paddingVertical: SPACING.sm,
                alignItems: 'center',
                backgroundColor: '#10B981',
              }}
            >
              {isActionLoading ? (
                <ActivityIndicator size="small" color="white" />
              ) : (
                <Text style={{ fontSize: FONT_SIZES.sm, fontWeight: '600', color: 'white' }}>Restore Meal</Text>
              )}
            </TouchableOpacity>
          )}
        </View>
      );
    }

    // Manually scheduled meal
    if (slot.slotStatus === 'already_scheduled' && slot.scheduledMeal) {
      const meal = slot.scheduledMeal;
      const thaliName = meal.items?.[0]?.name || 'Scheduled Meal';
      return (
        <View style={{
          backgroundColor: '#EFF6FF',
          borderRadius: 14,
          borderWidth: 1,
          borderColor: '#BFDBFE',
          padding: SPACING.lg,
          marginBottom: SPACING.md,
        }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: SPACING.sm }}>
            <MaterialCommunityIcons name={icon} size={22} color={iconColor} style={{ marginRight: SPACING.sm }} />
            <Text style={{ fontSize: FONT_SIZES.base, fontWeight: '700', color: '#1F2937', flex: 1 }}>{label}</Text>
            <View style={{ backgroundColor: '#DBEAFE', borderRadius: 8, paddingHorizontal: SPACING.sm, paddingVertical: 2 }}>
              <Text style={{ fontSize: FONT_SIZES.xs, fontWeight: '600', color: '#1D4ED8' }}>Scheduled</Text>
            </View>
          </View>
          <Text style={{ fontSize: FONT_SIZES.sm, fontWeight: '600', color: '#1F2937' }}>{thaliName}</Text>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: SPACING.xs }}>
            <Text style={{ fontSize: FONT_SIZES.xs, color: '#6B7280' }}>#{meal.orderNumber}</Text>
            <Text style={{ fontSize: FONT_SIZES.sm, fontWeight: '700', color: '#1F2937' }}>₹{meal.grandTotal}</Text>
          </View>
        </View>
      );
    }

    // Already scheduled (no meal details available)
    if (slot.slotStatus === 'already_scheduled' || slot.slotStatus === 'already_ordered') {
      return (
        <View style={{
          backgroundColor: '#EFF6FF',
          borderRadius: 14,
          borderWidth: 1,
          borderColor: '#BFDBFE',
          padding: SPACING.lg,
          marginBottom: SPACING.md,
        }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: SPACING.sm }}>
            <MaterialCommunityIcons name={icon} size={22} color={iconColor} style={{ marginRight: SPACING.sm }} />
            <Text style={{ fontSize: FONT_SIZES.base, fontWeight: '700', color: '#1F2937', flex: 1 }}>{label}</Text>
            <View style={{ backgroundColor: '#DBEAFE', borderRadius: 8, paddingHorizontal: SPACING.sm, paddingVertical: 2 }}>
              <Text style={{ fontSize: FONT_SIZES.xs, fontWeight: '600', color: '#1D4ED8' }}>
                {slot.slotStatus === 'already_ordered' ? 'Ordered' : 'Scheduled'}
              </Text>
            </View>
          </View>
          <Text style={{ fontSize: FONT_SIZES.sm, color: '#1D4ED8' }}>
            {slot.slotStatus === 'already_ordered' ? 'A meal has been ordered for this slot' : 'A meal is scheduled for this slot'}
          </Text>
        </View>
      );
    }

    // Available slot — multi-select toggle for bulk scheduling
    if (slot.slotStatus === 'available') {
      const slotKey = `${selectedDate}_${mealWindow}`;
      const isSelected = selectedSlots.has(slotKey);

      return (
        <TouchableOpacity
          onPress={() => toggleSlotSelection(slotKey)}
          activeOpacity={0.7}
          style={{
            backgroundColor: isSelected ? '#FFF7ED' : '#FFFFFF',
            borderRadius: 14,
            borderWidth: isSelected ? 2 : 1.5,
            borderColor: isSelected ? '#FE8733' : '#6EE7B7',
            borderStyle: isSelected ? 'solid' : 'dashed',
            padding: SPACING.lg,
            marginBottom: SPACING.md,
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: SPACING.sm }}>
            <MaterialCommunityIcons name={icon} size={22} color={iconColor} style={{ marginRight: SPACING.sm }} />
            <Text style={{ fontSize: FONT_SIZES.base, fontWeight: '700', color: '#1F2937', flex: 1 }}>{label}</Text>
            <MaterialCommunityIcons
              name={isSelected ? 'checkbox-marked' : 'checkbox-blank-outline'}
              size={24}
              color={isSelected ? '#FE8733' : '#9CA3AF'}
            />
          </View>
          <Text style={{ fontSize: FONT_SIZES.sm, color: isSelected ? '#FE8733' : '#6B7280' }}>
            {isSelected ? 'Selected for scheduling' : 'Tap to select for scheduling'}
          </Text>
        </TouchableOpacity>
      );
    }

    // Unavailable (cutoff_passed, not_serviceable, no_kitchen, or null)
    const reasonText = slot.reason || (slot.slotStatus === 'cutoff_passed' ? 'Ordering cutoff has passed' :
      slot.slotStatus === 'not_serviceable' ? 'Not serviceable at this address' :
      slot.slotStatus === 'no_kitchen' ? 'No kitchen available' : 'Not available');

    return (
      <View style={{
        backgroundColor: '#F9FAFB',
        borderRadius: 14,
        borderWidth: 1,
        borderColor: '#E5E7EB',
        padding: SPACING.lg,
        marginBottom: SPACING.md,
        opacity: 0.6,
      }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: SPACING.xs }}>
          <MaterialCommunityIcons name={icon} size={22} color="#9CA3AF" style={{ marginRight: SPACING.sm }} />
          <Text style={{ fontSize: FONT_SIZES.base, fontWeight: '700', color: '#9CA3AF', flex: 1 }}>{label}</Text>
        </View>
        <Text style={{ fontSize: FONT_SIZES.xs, color: '#9CA3AF' }}>{reasonText}</Text>
      </View>
    );
  };

  const currentAddress = addresses.find(a => a.id === currentAddressId);

  // No addresses
  if (addresses.length === 0) {
    return (
      <View style={{ flex: 1, backgroundColor: '#FFFFFF' }}>
        <StatusBar barStyle="light-content" backgroundColor="transparent" translucent />
        <LinearGradient colors={['#FD9E2F', '#FF6636']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={{ position: 'relative', overflow: 'hidden', borderBottomLeftRadius: 30, borderBottomRightRadius: 30, paddingBottom: 24 }}>
          <SafeAreaView edges={['top']}>
            <View className="flex-row items-center justify-between px-5 pt-4 pb-6">
              <TouchableOpacity onPress={() => navigation.goBack()}>
                <MaterialCommunityIcons name="arrow-left" size={24} color="white" />
              </TouchableOpacity>
              <Text style={{ color: 'white', fontSize: FONT_SIZES.h4, fontWeight: 'bold', flex: 1, textAlign: 'center' }} numberOfLines={1}>Meal Calendar</Text>
              <View style={{ width: 24 }} />
            </View>
          </SafeAreaView>
        </LinearGradient>
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: SPACING.xl }}>
          <MaterialCommunityIcons name="map-marker-plus-outline" size={64} color="#D1D5DB" />
          <Text style={{ fontSize: FONT_SIZES.lg, fontWeight: '600', color: '#374151', marginTop: SPACING.lg, textAlign: 'center' }}>
            No Delivery Address
          </Text>
          <Text style={{ fontSize: FONT_SIZES.sm, color: '#6B7280', marginTop: SPACING.sm, textAlign: 'center' }}>
            Add a delivery address to view your meal calendar
          </Text>
          <TouchableOpacity
            onPress={() => navigation.navigate('Address')}
            style={{
              marginTop: SPACING.xl,
              backgroundColor: '#FE8733',
              borderRadius: 12,
              paddingVertical: SPACING.md,
              paddingHorizontal: SPACING['2xl'],
            }}
          >
            <Text style={{ color: 'white', fontSize: FONT_SIZES.base, fontWeight: '600' }}>Add Address</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: '#F9FAFB' }}>
      <StatusBar barStyle="light-content" backgroundColor="transparent" translucent />

      {/* Header */}
      <LinearGradient colors={['#FD9E2F', '#FF6636']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={{ position: 'relative', overflow: 'hidden', borderBottomLeftRadius: 30, borderBottomRightRadius: 30, paddingBottom: 24 }}>
        <SafeAreaView edges={['top']}>
          <View className="flex-row items-center justify-between px-5 pt-4 pb-6">
            <TouchableOpacity onPress={() => navigation.goBack()}>
              <MaterialCommunityIcons name="arrow-left" size={24} color="white" />
            </TouchableOpacity>
            <Text style={{ color: 'white', fontSize: FONT_SIZES.h4, fontWeight: 'bold', flex: 1, textAlign: 'center' }} numberOfLines={1}>Meal Calendar</Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: SPACING.sm }}>
              {selectedSlots.size > 0 && (
                <TouchableOpacity
                  onPress={() => setSelectedSlots(new Set())}
                  style={{
                    backgroundColor: 'rgba(255,255,255,0.25)',
                    borderRadius: 10,
                    paddingHorizontal: SPACING.sm + 2,
                    paddingVertical: SPACING.xs,
                    flexDirection: 'row',
                    alignItems: 'center',
                  }}
                >
                  <MaterialCommunityIcons name="close-circle-outline" size={16} color="white" style={{ marginRight: 4 }} />
                  <Text style={{ color: 'white', fontSize: FONT_SIZES.xs, fontWeight: '600' }}>Clear ({selectedSlots.size})</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity
                onPress={() => navigation.navigate('MyScheduledMeals')}
                style={{
                  backgroundColor: 'rgba(255,255,255,0.2)',
                  borderRadius: 10,
                  paddingHorizontal: SPACING.sm + 2,
                  paddingVertical: SPACING.xs,
                  flexDirection: 'row',
                  alignItems: 'center',
                }}
              >
                <MaterialCommunityIcons name="format-list-bulleted" size={16} color="white" style={{ marginRight: 4 }} />
                <Text style={{ color: 'white', fontSize: FONT_SIZES.xs, fontWeight: '600' }}>List</Text>
              </TouchableOpacity>
            </View>
          </View>
        </SafeAreaView>
      </LinearGradient>

      <ScrollView automaticallyAdjustContentInsets={false} contentInsetAdjustmentBehavior="never" style={{ flex: 1 }}>
        {/* Address Selector */}
        <TouchableOpacity
          onPress={() => setShowAddressPicker(true)}
          style={{
            margin: SPACING.lg,
            backgroundColor: '#FFFFFF',
            borderRadius: 12,
            padding: SPACING.md,
            flexDirection: 'row',
            alignItems: 'center',
            borderWidth: 1,
            borderColor: '#E5E7EB',
          }}
        >
          <MaterialCommunityIcons name="map-marker-outline" size={20} color="#FE8733" style={{ marginRight: SPACING.sm }} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: FONT_SIZES.xs, color: '#6B7280' }}>Showing calendar for</Text>
            <Text style={{ fontSize: FONT_SIZES.sm, fontWeight: '600', color: '#1F2937' }} numberOfLines={1}>
              {currentAddress ? `${currentAddress.label} - ${currentAddress.addressLine1}` : 'Select an address'}
            </Text>
          </View>
          <MaterialCommunityIcons name="chevron-down" size={20} color="#9CA3AF" />
        </TouchableOpacity>

        {isLoading ? (
          <View style={{ paddingVertical: SPACING['5xl'], alignItems: 'center' }}>
            <ActivityIndicator size="large" color="#FE8733" />
            <Text style={{ marginTop: SPACING.md, fontSize: FONT_SIZES.sm, color: '#6B7280' }}>Loading meal calendar...</Text>
          </View>
        ) : (
          <>
            {/* Calendar */}
            <View style={{
              marginHorizontal: SPACING.lg,
              backgroundColor: '#FFFFFF',
              borderRadius: 16,
              overflow: 'hidden',
              shadowColor: '#000',
              shadowOffset: { width: 0, height: 1 },
              shadowOpacity: 0.05,
              shadowRadius: 3,
              elevation: 2,
            }}>
              <Calendar
                current={todayStr}
                minDate={todayStr}
                markedDates={markedDates}
                onDayPress={handleDatePress}
                markingType="multi-dot"
                renderHeader={(date: any) => {
                  const d = date instanceof Date ? date : new Date(date);
                  const month = d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
                  return (
                    <Text style={{ fontSize: 18, fontWeight: 'bold', color: '#1F2937' }}>
                      {month}
                    </Text>
                  );
                }}
                renderArrow={(direction: 'left' | 'right') => (
                  <MaterialCommunityIcons
                    name={direction === 'left' ? 'chevron-left' : 'chevron-right'}
                    size={24}
                    color="#FE8733"
                  />
                )}
                theme={{
                  backgroundColor: '#FFFFFF',
                  calendarBackground: '#FFFFFF',
                  textSectionTitleColor: '#6B7280',
                  selectedDayBackgroundColor: '#FE8733',
                  selectedDayTextColor: '#FFFFFF',
                  todayTextColor: '#FE8733',
                  dayTextColor: '#1F2937',
                  textDisabledColor: '#D1D5DB',
                  arrowColor: '#FE8733',
                  monthTextColor: '#1F2937',
                  textMonthFontWeight: 'bold' as any,
                  textDayFontSize: 16,
                  textMonthFontSize: 18,
                }}
              />

              {/* Legend */}
              <View style={{ paddingHorizontal: SPACING.lg, paddingVertical: SPACING.md, borderTopWidth: 1, borderTopColor: '#F3F4F6' }}>
                <Text style={{ fontSize: FONT_SIZES.xs, fontWeight: '600', color: '#6B7280', marginBottom: SPACING.sm }}>Legend</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.md }}>
                  {[
                    { color: '#10B981', label: 'Auto-Order' },
                    { color: '#EF4444', label: 'Skipped / Closed' },
                    { color: '#3B82F6', label: 'Scheduled' },
                    { color: '#D1D5DB', label: 'Available' },
                  ].map(item => (
                    <View key={item.label} style={{ flexDirection: 'row', alignItems: 'center' }}>
                      <View style={{
                        width: 10,
                        height: 10,
                        borderRadius: 5,
                        backgroundColor: item.color,
                        marginRight: 4,
                      }} />
                      <Text style={{ fontSize: FONT_SIZES.xs, color: '#6B7280' }}>{item.label}</Text>
                    </View>
                  ))}
                </View>
              </View>
            </View>

            {/* Quick Actions */}
            <View style={{
              marginHorizontal: SPACING.lg,
              marginTop: SPACING.lg,
              flexDirection: 'row',
              gap: SPACING.sm,
            }}>
              <TouchableOpacity
                onPress={() => navigation.navigate('MyScheduledMeals')}
                style={{
                  flex: 1,
                  backgroundColor: '#FFFFFF',
                  borderRadius: 12,
                  padding: SPACING.md,
                  flexDirection: 'row',
                  alignItems: 'center',
                  borderWidth: 1,
                  borderColor: '#E5E7EB',
                }}
              >
                <MaterialCommunityIcons name="calendar-text" size={20} color="#FE8733" style={{ marginRight: SPACING.sm }} />
                <Text style={{ fontSize: FONT_SIZES.xs, fontWeight: '600', color: '#1F2937' }}>My Meals</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => navigation.navigate('AutoOrderSettings')}
                style={{
                  flex: 1,
                  backgroundColor: '#FFFFFF',
                  borderRadius: 12,
                  padding: SPACING.md,
                  flexDirection: 'row',
                  alignItems: 'center',
                  borderWidth: 1,
                  borderColor: '#E5E7EB',
                }}
              >
                <MaterialCommunityIcons name="refresh-auto" size={20} color="#FE8733" style={{ marginRight: SPACING.sm }} />
                <Text style={{ fontSize: FONT_SIZES.xs, fontWeight: '600', color: '#1F2937' }}>Auto-Order</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => currentAddressId && navigation.navigate('AutoOrderAddons', { addressId: currentAddressId })}
                style={{
                  flex: 1,
                  backgroundColor: '#FFF7ED',
                  borderRadius: 12,
                  padding: SPACING.md,
                  flexDirection: 'row',
                  alignItems: 'center',
                  borderWidth: 1,
                  borderColor: '#FED7AA',
                }}
              >
                <MaterialCommunityIcons name="plus" size={20} color="#FE8733" style={{ marginRight: 2 }} />
                <Text style={{ fontSize: FONT_SIZES.xs, fontWeight: '600', color: '#FE8733' }}>Add Add-ons</Text>
              </TouchableOpacity>
            </View>

            {/* Bottom spacer for panel and floating action bar */}
            {selectedDate && <View style={{ height: 400 }} />}
            <View style={{ height: SPACING['4xl'] + insets.bottom + (selectedSlots.size > 0 ? 80 : 0) }} />
          </>
        )}
      </ScrollView>

      {/* Bottom Panel */}
      {selectedDate && (
        <Animated.View
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 0,
            transform: [{
              translateY: panelHeight.interpolate({
                inputRange: [0, 1],
                outputRange: [400, 0],
              }),
            }],
          }}
        >
          <View style={{
            backgroundColor: '#FFFFFF',
            borderTopLeftRadius: 24,
            borderTopRightRadius: 24,
            shadowColor: '#000',
            shadowOffset: { width: 0, height: -3 },
            shadowOpacity: 0.15,
            shadowRadius: 12,
            elevation: 8,
          }}>
            {/* Handle */}
            <View style={{ alignItems: 'center', paddingVertical: SPACING.md }}>
              <View style={{ width: 40, height: 4, backgroundColor: '#D1D5DB', borderRadius: 2 }} />
            </View>

            <View style={{ paddingHorizontal: SPACING.xl, paddingBottom: SPACING.xl + insets.bottom }}>
              {/* Date header */}
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: SPACING.lg }}>
                <View>
                  <Text style={{ fontSize: FONT_SIZES.lg, fontWeight: 'bold', color: '#1F2937' }}>
                    {formatShortDate(selectedDate)}
                  </Text>
                  <Text style={{ fontSize: FONT_SIZES.xs, color: '#6B7280', marginTop: 2 }}>
                    Tap a slot to take action
                  </Text>
                </View>
                <TouchableOpacity
                  onPress={closePanel}
                  style={{
                    width: TOUCH_TARGETS.minimum,
                    height: TOUCH_TARGETS.minimum,
                    borderRadius: TOUCH_TARGETS.minimum / 2,
                    backgroundColor: '#F3F4F6',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <MaterialCommunityIcons name="close" size={20} color="#6B7280" />
                </TouchableOpacity>
              </View>

              {/* Slot cards */}
              <ScrollView automaticallyAdjustContentInsets={false} contentInsetAdjustmentBehavior="never" style={{ maxHeight: 300 }} showsVerticalScrollIndicator={false}>
                {renderSlotCard('LUNCH')}
                {renderSlotCard('DINNER')}
              </ScrollView>
            </View>
          </View>
        </Animated.View>
      )}

      {/* Floating Action Bar for Bulk Scheduling */}
      {selectedSlots.size > 0 && (
        <View style={{
          position: 'absolute',
          bottom: 0,
          left: 0,
          right: 0,
          backgroundColor: '#FE8733',
          paddingVertical: SPACING.md,
          paddingHorizontal: SPACING.xl,
          paddingBottom: SPACING.md + insets.bottom,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          borderTopLeftRadius: 16,
          borderTopRightRadius: 16,
          shadowColor: '#000',
          shadowOffset: { width: 0, height: -2 },
          shadowOpacity: 0.2,
          shadowRadius: 8,
          elevation: 8,
        }}>
          <View>
            <Text style={{ color: 'white', fontWeight: 'bold', fontSize: FONT_SIZES.base }}>
              {selectedSlots.size} meal{selectedSlots.size > 1 ? 's' : ''} selected
            </Text>
            <Text style={{ color: 'rgba(255,255,255,0.8)', fontSize: FONT_SIZES.xs }}>
              Continue to see pricing
            </Text>
          </View>
          <TouchableOpacity
            onPress={handleContinueToPricing}
            style={{
              backgroundColor: 'white',
              borderRadius: 10,
              paddingVertical: SPACING.sm,
              paddingHorizontal: SPACING.xl,
            }}
          >
            <Text style={{ color: '#FE8733', fontWeight: '700', fontSize: FONT_SIZES.sm }}>Continue</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Address Picker Modal */}
      <Modal visible={showAddressPicker} transparent animationType="slide">
        <TouchableOpacity
          style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)' }}
          activeOpacity={1}
          onPress={() => setShowAddressPicker(false)}
        >
          <View style={{ flex: 1 }} />
          <View style={{
            backgroundColor: 'white',
            borderTopLeftRadius: 20,
            borderTopRightRadius: 20,
            maxHeight: '60%',
            paddingTop: SPACING.lg,
            paddingBottom: insets.bottom + SPACING.lg,
          }}>
            <View style={{ width: 40, height: 4, backgroundColor: '#D1D5DB', borderRadius: 2, alignSelf: 'center', marginBottom: SPACING.lg }} />
            <Text style={{ fontSize: FONT_SIZES.lg, fontWeight: 'bold', color: '#1F2937', paddingHorizontal: SPACING.lg, marginBottom: SPACING.md }}>
              Select Delivery Address
            </Text>
            <FlatList
              data={addresses}
              keyExtractor={item => item.id}
              renderItem={({ item }) => (
                <TouchableOpacity
                  onPress={() => handleAddressChange(item.id)}
                  style={{
                    paddingHorizontal: SPACING.lg,
                    paddingVertical: SPACING.md,
                    borderBottomWidth: 1,
                    borderBottomColor: '#F3F4F6',
                    flexDirection: 'row',
                    alignItems: 'center',
                    backgroundColor: item.id === currentAddressId ? '#FFF7ED' : 'white',
                  }}
                >
                  <MaterialCommunityIcons
                    name={item.label === 'Home' ? 'home-outline' : item.label === 'Office' ? 'office-building-outline' : 'map-marker-outline'}
                    size={20}
                    color={item.id === currentAddressId ? '#FE8733' : '#6B7280'}
                    style={{ marginRight: SPACING.md }}
                  />
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: FONT_SIZES.sm, fontWeight: '600', color: item.id === currentAddressId ? '#FE8733' : '#1F2937' }}>
                      {item.label}
                    </Text>
                    <Text style={{ fontSize: FONT_SIZES.xs, color: '#6B7280', marginTop: 2 }} numberOfLines={1}>
                      {item.addressLine1}, {item.locality}
                    </Text>
                  </View>
                  {item.id === currentAddressId && (
                    <MaterialCommunityIcons name="check-circle" size={20} color="#FE8733" />
                  )}
                </TouchableOpacity>
              )}
            />
            <TouchableOpacity
              onPress={() => {
                setShowAddressPicker(false);
                navigation.navigate('Address');
              }}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                paddingHorizontal: SPACING.lg,
                paddingVertical: SPACING.md,
                marginTop: SPACING.xs,
                borderTopWidth: 1,
                borderTopColor: '#F3F4F6',
              }}
            >
              <MaterialCommunityIcons name="plus-circle-outline" size={20} color="#FE8733" style={{ marginRight: SPACING.md }} />
              <Text style={{ fontSize: FONT_SIZES.sm, fontWeight: '600', color: '#FE8733' }}>Add new address</Text>
            </TouchableOpacity>
          </View>
        </TouchableOpacity>
      </Modal>

      {/* Partial-skip quantity picker (multi-thali setups) */}
      <Modal visible={!!skipPicker} transparent animationType="fade" onRequestClose={() => setSkipPicker(null)}>
        <TouchableOpacity
          style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', padding: SPACING.lg }}
          activeOpacity={1}
          onPress={() => setSkipPicker(null)}
        >
          <TouchableOpacity activeOpacity={1} style={{ backgroundColor: 'white', borderRadius: 20, padding: SPACING.lg }}>
            {skipPicker && (() => {
              const { maxThali } = skipPicker;
              const keep = maxThali - skipQty;
              const isAll = skipQty >= maxThali;
              const mealLabel = skipPicker.mealWindow.charAt(0) + skipPicker.mealWindow.slice(1).toLowerCase();
              return (
                <>
                  <Text style={{ fontSize: FONT_SIZES.lg, fontWeight: 'bold', color: '#1F2937', textAlign: 'center', marginBottom: SPACING.xs }}>
                    Skip {mealLabel}
                  </Text>
                  <Text style={{ fontSize: FONT_SIZES.sm, color: '#6B7280', textAlign: 'center', marginBottom: SPACING.lg }}>
                    This slot auto-orders {maxThali} thalis. How many do you want to skip?
                  </Text>

                  {/* Stepper */}
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', marginBottom: SPACING.md }}>
                    <TouchableOpacity
                      onPress={() => setSkipQty(q => Math.max(1, q - 1))}
                      disabled={skipQty <= 1}
                      style={{ width: 44, height: 44, borderRadius: 22, borderWidth: 1, borderColor: skipQty <= 1 ? '#E5E7EB' : '#FCA5A5', alignItems: 'center', justifyContent: 'center', backgroundColor: skipQty <= 1 ? '#F9FAFB' : '#FFF5F5' }}
                    >
                      <MaterialCommunityIcons name="minus" size={22} color={skipQty <= 1 ? '#D1D5DB' : '#DC2626'} />
                    </TouchableOpacity>
                    <Text style={{ fontSize: 28, fontWeight: '800', color: '#1F2937', minWidth: 64, textAlign: 'center' }}>{skipQty}</Text>
                    <TouchableOpacity
                      onPress={() => setSkipQty(q => Math.min(maxThali, q + 1))}
                      disabled={skipQty >= maxThali}
                      style={{ width: 44, height: 44, borderRadius: 22, borderWidth: 1, borderColor: skipQty >= maxThali ? '#E5E7EB' : '#FCA5A5', alignItems: 'center', justifyContent: 'center', backgroundColor: skipQty >= maxThali ? '#F9FAFB' : '#FFF5F5' }}
                    >
                      <MaterialCommunityIcons name="plus" size={22} color={skipQty >= maxThali ? '#D1D5DB' : '#DC2626'} />
                    </TouchableOpacity>
                  </View>

                  <Text style={{ fontSize: FONT_SIZES.sm, color: isAll ? '#DC2626' : '#047857', textAlign: 'center', fontWeight: '600', marginBottom: SPACING.lg }}>
                    {isAll ? 'Skips the entire meal' : `Keeps ${keep} thali${keep > 1 ? 's' : ''} this day`}
                  </Text>

                  <View style={{ flexDirection: 'row', gap: SPACING.sm }}>
                    <TouchableOpacity
                      onPress={() => setSkipPicker(null)}
                      style={{ flex: 1, paddingVertical: SPACING.md, borderRadius: 12, borderWidth: 1, borderColor: '#E5E7EB', alignItems: 'center' }}
                    >
                      <Text style={{ fontSize: FONT_SIZES.sm, fontWeight: '600', color: '#6B7280' }}>Cancel</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={confirmSkipQuantity}
                      disabled={isActionLoading}
                      style={{ flex: 1, paddingVertical: SPACING.md, borderRadius: 12, backgroundColor: '#DC2626', alignItems: 'center' }}
                    >
                      <Text style={{ fontSize: FONT_SIZES.sm, fontWeight: '700', color: 'white' }}>
                        {isAll ? 'Skip meal' : `Skip ${skipQty}`}
                      </Text>
                    </TouchableOpacity>
                  </View>
                </>
              );
            })()}
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>
    </View>
  );
};

export default MealCalendarScreen;
