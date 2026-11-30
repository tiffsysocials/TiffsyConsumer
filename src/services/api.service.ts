import axios, { AxiosInstance } from 'axios';
import { Platform } from 'react-native';
import DeviceInfo from 'react-native-device-info';
import hotUpdate from 'react-native-ota-hot-update';
import {
  getAuthToken,
  clearAuthToken,
  storeAuthToken,
  refreshAuthToken,
  isTokenExpiringSoon,
  AuthRefreshError,
} from './auth.token.service';
import { authEvents } from './auth.events';

// Backend base URL.
// PRODUCTION (CloudFront) — used for Play Store builds.
const BASE_URL = 'https://d31od4t2t5epcb.cloudfront.net';
// TEST (Render) — flip to this for dev/testing against staging:
// const BASE_URL = 'https://tiffsy-backend-8ecm.onrender.com';
// const BASE_URL = 'http://192.168.1.4:5005';
// const BASE_URL = 'http://192.168.29.69:5005';

// Capture the RUNNING OTA bundle version once at startup — before any new bundle
// downloads this session (a download changes getCurrentVersion but NOT what's
// actually executing until the next cold start, so reading it lazily per-request
// would over-report the pending version). Sent as X-Bundle-Version so the backend
// records which JS bundle each device is really running (0 = embedded, no OTA).
let runningBundleVersion = '0';
hotUpdate
  .getCurrentVersion()
  .then((v) => {
    runningBundleVersion = String(v || 0);
  })
  .catch(() => {});

// Type definitions for API responses

/** Consumer promo campaign served by GET /api/app/config (data.promo). Null = off. */
export interface PromoConfig {
  code: string | null;
  ctaTarget: string;
  validTill: string | null;
  popup: {
    title: string;
    body: string;
    ctaLabel: string;
    // Optional badge shown above the title (e.g. "LIMITED-TIME OFFER").
    // Omit/empty for campaigns that aren't a time-limited offer.
    badgeLabel?: string | null;
    // Whether to show the "Valid till" line (sourced from top-level
    // validTill, which always drives server-side expiry regardless).
    showValidTill?: boolean;
  } | null;
  banner: { text: string } | null;
}

/**
 * A bulk-quantity pricing tier served by GET /api/app/config (data.bulkTiers),
 * ascending by minMeals. Same config the backend prices from, so the Bulk
 * Scheduling page advertises exactly what the order will be charged. Empty
 * array = engine off.
 */
export interface BulkTierConfig {
  minMeals: number;
  type: 'PERCENTAGE' | 'FLAT' | 'FREE_DELIVERY' | 'UNIT_PRICE' | 'FREE_MEALS'
    | 'BONUS_VOUCHER' | 'FREE_ADDON_VALUE' | 'CASHBACK';
  value: number;
  maxDiscountAmount?: number | null;
}

/**
 * Bulk-ordering limits served by GET /api/app/config (data.bulkOrder). Null
 * when the backend predates the feature — callers must fall back.
 */
export interface BulkOrderLimits {
  enabled: boolean;
  minThalisPerOrder: number;
  maxThalisPerOrder: number;
  minLeadHours: number;
  maxDaysAhead: number;
  packagingOptions: Array<{ code: string; label: string; enabled?: boolean }>;
}

/**
 * Orderable date/window options for a bulk order, resolved server-side against
 * the kitchen serving the address — its weekly off-days, holiday closures,
 * operating hours and the lead-time rule. `days` is ascending by date and only
 * contains dates with at least one open meal window.
 */
export interface BulkOrderAvailability {
  enabled: boolean;
  kitchenId?: string;
  minThalisPerOrder: number;
  maxThalisPerOrder: number;
  minLeadHours: number;
  days?: Array<{ date: string; mealWindows: Array<'LUNCH' | 'DINNER'> }>;
}

export interface UserData {
  _id: string;
  phone: string;
  role: string;
  name?: string;
  email?: string;
  dietaryPreferences?: string[];
  profileImage?: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface VerifyOtpResponse {
  success: boolean;
  message: string;
  data: {
    user: UserData | null;
    token?: string;
    expiresIn?: number;
    registrationToken?: string;
    isNewUser: boolean;
    isProfileComplete: boolean;
    approvalStatus?: string;
    rejectionReason?: string;
  };
}

export interface RegisterUserResponse {
  success: boolean;
  message: string;
  data: {
    user: UserData;
    token: string;
    expiresIn: number;
    isProfileComplete: boolean;
  };
}

export interface ZoneLookupResponse {
  status: number;
  message: string;
  data: {
    found: boolean;
    zone: {
      _id: string;
      pincode: string;
      name: string;
      city: string;
    } | null;
    isServiceable: boolean;
    message: string;
  };
}

export interface FcmTokenResponse {
  status: number;
  message: string;
  data: null;
}

export interface UpdateProfileResponse {
  status: number;
  message: string;
  data: {
    user: UserData;
    isProfileComplete: boolean;
  };
}

export interface ServiceabilityResponse {
  success: boolean;
  message: string;
  data: {
    isServiceable: boolean;
    message: string;
  };
}

export interface AddressData {
  label: string;
  addressLine1: string;
  addressLine2?: string;
  landmark?: string;
  locality: string;
  city: string;
  state: string;
  pincode: string;
  contactName: string;
  contactPhone: string;
  coordinates?: {
    latitude: number;
    longitude: number;
  };
  isDefault?: boolean;
}

export interface ServerAddress {
  _id: string;
  userId: string;
  label: string;
  addressLine1: string;
  addressLine2?: string;
  landmark?: string;
  locality: string;
  city: string;
  state: string;
  pincode: string;
  contactName: string;
  contactPhone: string;
  coordinates?: {
    latitude: number;
    longitude: number;
  };
  isDefault: boolean;
  zoneId?: string;
  isServiceable: boolean;
  isDeleted: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateAddressResponse {
  status: number;
  message: string;
  data: {
    address: ServerAddress;
    isServiceable: boolean;
    zone?: {
      _id: string;
      name: string;
      city: string;
    };
  };
}

export interface GetAddressesResponse {
  success: boolean;
  message: string;
  data: {
    addresses: ServerAddress[];
  };
}

export interface UpdateAddressResponse {
  success: boolean;
  message: string;
  data: {
    address: ServerAddress;
  };
}

export interface DeleteAddressResponse {
  success: boolean;
  message: string;
  data: null;
}

export interface KitchenData {
  id: string;
  displayName: string;
  fulfilledBy: string;
  type: string;
  isPremium: boolean;
  isGourmet: boolean;
  rating: number;
  totalRatings: number;
}

// New types for zone/kitchen/menu flow
export interface ZoneData {
  _id: string;
  pincode: string;
  name: string;
  city: string;
  state: string;
  status: string;
  orderingEnabled: boolean;
}

export interface ZoneLookupFullResponse {
  success: boolean;
  data: ZoneData;
}

export interface KitchenInfo {
  _id: string;
  name: string;
  code: string;
  type: 'TIFFSY' | 'PARTNER';
  premiumFlag: boolean;
  gourmetFlag: boolean;
  logo?: string;
  coverImage?: string;
  description?: string;
  cuisineTypes: string[];
  averageRating: number;
  totalRatings: number;
  isAcceptingOrders: boolean;
  operatingHours?: {
    lunch?: {
      startTime: string;  // Format: "HH:mm"
      endTime: string;
    };
    dinner?: {
      startTime: string;
      endTime: string;
    };
    onDemand?: {
      startTime: string;
      endTime: string;
      isAlwaysOpen: boolean;
    };
  };
  isTiffsyKitchen?: boolean;
  badges?: string[];
}

export interface KitchensForZoneResponse {
  success: boolean;
  message?: string;
  data: {
    tiffsyKitchens: KitchenInfo[];
    partnerKitchens: KitchenInfo[];
  } | KitchenInfo[]; // Support both old and new response formats
}

export interface AddonItem {
  _id: string;
  name: string;
  price: number;
  dietaryType: 'VEG' | 'NON-VEG' | 'VEGAN';
  description?: string;
  category?: string;
}

export interface MenuItem {
  _id: string;
  name: string;
  description?: string;
  category?: string;
  menuType: 'MEAL_MENU' | 'ON_DEMAND_MENU';
  mealWindow?: 'LUNCH' | 'DINNER';
  price: number;
  discountedPrice?: number;
  portionSize?: string;
  dietaryType: 'VEG' | 'NON-VEG' | 'VEGAN';
  spiceLevel?: 'LOW' | 'MEDIUM' | 'HIGH';
  includes?: string[];
  images?: string[];
  thumbnailImage?: string;
  isAvailable: boolean;
  isJainFriendly?: boolean;
  isFeatured?: boolean;
  cutoffTime?: string;
  isPastCutoff?: boolean;
  canUseVoucher?: boolean;
  canOrder?: boolean;
  voucherCutoffTime?: string;
  orderCutoffTime?: string;
  cutoffMessage?: string;
  addonIds?: AddonItem[];
}

export interface KitchenMenuResponse {
  success: boolean;
  data: {
    mealMenu: {
      lunch?: MenuItem;
      dinner?: MenuItem;
    };
    onDemandMenu: MenuItem[];
  };
}

/**
 * Phase 6: matched DeliveryZone pricing for a single meal window.
 * Returned as part of ServiceableKitchensV2Response when the backend
 * resolves the customer's address against the new DeliveryZone model.
 */
export interface MatchedZonePricing {
  deliveryFee: number;
  platformFee: number;
  handlingFee: number;
  serviceFee: number;
  packagingFee: number;
  minOrderAmount: number;
  freeDeliveryAbove: number | null;
}

export interface CorporatePlan {
  _id: string;
  corporateId: string;
  name: string;
  description?: string;
  voucherCount: number;
  price: number;
  originalPrice?: number | null;
  voucherValidityDays: number;
  perMealDeliveryFee: number;
  // GST treatment — mirrors SubscriptionPlan. Needed client-side so the
  // purchase screen's "Pay now" total (pack + prepaid delivery fees) exactly
  // matches what buildCorporatePurchaseQuote() charges server-side.
  taxRate?: number;
  taxInclusive?: boolean;
  status: string;
}

// Corporate Meals auto-order setup — mirrors the personal system's
// autoOrderSetups[] shape but scoped to one fixed office address (no address
// field needed). thalisPerMeal locks after creation.
export interface CorporateAutoOrderSetup {
  _id: string;
  userId: string;
  corporateId: string;
  enabled: boolean;
  mealWindows: Array<'LUNCH' | 'DINNER'>;
  weeklySchedule: WeeklySchedule;
  thalisPerMeal: number;
  isPaused: boolean;
  pausedUntil?: string | null;
  skippedSlots?: Array<{ date: string; mealWindow: 'LUNCH' | 'DINNER'; skippedQuantity?: number | null }>;
}

// Corporate purchase quote — the live distance-tier per-meal fee stack for the
// locked office + prepaid total + grand total. Computed server-side (the phone
// can't run the pricing engine) and shown on the purchase screen; the same fee
// is locked onto the CorporatePurchase at fulfillment.
export interface CorporatePerMealFees {
  deliveryFee: number;
  platformFee: number;
  serviceFee: number;
  packagingFee: number;
  handlingFee: number;
  taxAmount: number;
  total: number;
  source: 'DISTANCE_TIER' | 'FLAT_FALLBACK';
  distanceKm?: number | null;
}

export interface CorporatePurchaseQuote {
  planId: string;
  corporateId: string;
  planSnapshot: {
    name: string;
    voucherCount: number;
    price: number;
    voucherValidityDays: number;
    perMealDeliveryFee: number;
    taxRate: number;
    taxInclusive: boolean;
  };
  basePrice: number;
  taxAmount: number;
  perMealFees: CorporatePerMealFees;
  feesPrepaid: number;
  grandTotal: number;
}

export interface ServiceableKitchenV2 {
  kitchen: KitchenInfo;
  matchedZone: {
    _id: string;
    name: string;
    priority: number;
  };
  matchedArea: {
    _id: string;
    name: string;
    pincode: string;
  } | null;
  fees: MatchedZonePricing;
  /** Phase 8 — kitchen → customer Haversine distance in km (0.1 precision).
   *  Absent when either side lacks coordinates. */
  distanceKm?: number;
  /** Whole-day closure (weekly off-day / holiday, IST) — server-computed.
   *  Absent on older backends. */
  isClosedToday?: boolean;
  closureReason?: string | null;
}

export interface ServiceableKitchensV2Response {
  success: boolean;
  message?: string;
  data: {
    kitchens: ServiceableKitchenV2[];
    count: number;
    mealWindow: 'LUNCH' | 'DINNER';
    message?: string;
  };
}

export interface AddressKitchensResponse {
  success: boolean;
  message?: string;
  data: {
    address: {
      _id: string;
      label: string;
      zoneId: string;
    };
    tiffsyKitchens?: KitchenInfo[];
    partnerKitchens?: KitchenInfo[];
    kitchens?: KitchenInfo[]; // Legacy support
  };
}

export interface HomeFeedResponse {
  success: boolean;
  message: string;
  data: {
    address?: {
      id: string;
      label: string;
      addressLine1: string;
      locality: string;
      city: string;
    };
    kitchen?: KitchenData;
    _kitchenId?: string;
    alternativeKitchens?: KitchenData[];
    hasAlternatives?: boolean;
    mealWindow?: {
      current: string;
      isLunchActive: boolean;
      isDinnerActive: boolean;
    };
    menu?: {
      mealMenu?: {
        lunch?: any;
        dinner?: any;
      };
      onDemandMenu?: any[];
    };
    vouchers?: {
      lunch: number;
      dinner: number;
      total: number;
    };
    requiresAddressSetup?: boolean;
    isServiceable?: boolean;
  };
}

// ============================================
// COUPON TYPES
// ============================================

export type CouponDiscountType =
  | 'PERCENTAGE'
  | 'FLAT'
  | 'FREE_DELIVERY'
  | 'FREE_ADDON_COUNT'
  | 'FREE_ADDON_VALUE'
  | 'FREE_EXTRA_VOUCHER';

export interface Coupon {
  code: string;
  name: string;
  description?: string;
  discountType: CouponDiscountType;
  discountValue: number;
  maxDiscountAmount?: number | null;
  freeAddonCount?: number | null;
  freeAddonMaxValue?: number | null;
  extraVoucherCount?: number | null;
  applicableMenuTypes: ('MEAL_MENU' | 'ON_DEMAND_MENU')[];
  minOrderValue: number;
  termsAndConditions?: string | null;
  validTill: string;
  usesRemaining: number;
  bannerImage?: string | null;
}

/** Coupon applicable to a voucher-pack (plan) purchase. */
export interface PlanCoupon {
  code: string;
  name: string;
  description?: string;
  discountType: 'PERCENTAGE' | 'FLAT' | 'FREE_EXTRA_VOUCHER';
  discountValue: number;
  maxDiscountAmount?: number | null;
  extraVoucherCount?: number | null;
  extraVoucherExpiryDays?: number | null;
  minOrderValue: number;
  perUserLimit?: number;
  validTill: string;
  termsAndConditions?: string | null;
  bannerImage?: string | null;
}

export interface GetAvailableCouponsParams {
  kitchenId?: string;
  zoneId?: string;
  /** Phase 6: per-kitchen DeliveryZone ID (preferred over zoneId post-cutover) */
  deliveryZoneId?: string;
  orderValue?: number;
  menuType?: 'MEAL_MENU' | 'ON_DEMAND_MENU';
}

export interface GetAvailableCouponsResponse {
  code: number;
  success: boolean;
  message: string;
  data: {
    coupons: Coupon[];
  };
}

export interface ValidateCouponRequest {
  code: string;
  kitchenId: string;
  /** Legacy pincode-Zone ID. Send empty string if not available. */
  zoneId: string;
  /** Phase 6: per-kitchen DeliveryZone ID from the matched zone. Optional. */
  deliveryZoneId?: string;
  orderValue: number;
  itemCount: number;
  menuType: 'MEAL_MENU' | 'ON_DEMAND_MENU';
}

export type CouponRejectionReason =
  | 'INVALID_CODE'
  | 'EXPIRED'
  | 'EXHAUSTED'
  | 'INACTIVE'
  | 'NOT_STARTED'
  | 'USER_LIMIT_EXCEEDED'
  | 'WRONG_MENU_TYPE'
  | 'KITCHEN_NOT_APPLICABLE'
  | 'ZONE_NOT_APPLICABLE'
  | 'MIN_ORDER_NOT_MET'
  | 'MIN_ITEMS_NOT_MET'
  | 'NEW_USERS_ONLY'
  | 'EXISTING_USERS_ONLY'
  | 'NOT_ELIGIBLE_USER'
  | 'FIRST_ORDER_ONLY';

export const COUPON_REJECTION_MESSAGES: Record<CouponRejectionReason, string> = {
  INVALID_CODE: 'Invalid coupon code',
  EXPIRED: 'This coupon has expired',
  EXHAUSTED: 'This coupon has been fully redeemed',
  INACTIVE: 'This coupon is not active',
  NOT_STARTED: 'This coupon is not yet valid',
  USER_LIMIT_EXCEEDED: "You've already used this coupon",
  WRONG_MENU_TYPE: 'This coupon is not valid for this order type',
  KITCHEN_NOT_APPLICABLE: 'This coupon is not valid for this kitchen',
  ZONE_NOT_APPLICABLE: 'This coupon is not valid in your area',
  MIN_ORDER_NOT_MET: 'Minimum order value not met',
  MIN_ITEMS_NOT_MET: 'Minimum items not met',
  NEW_USERS_ONLY: 'This coupon is for new users only',
  EXISTING_USERS_ONLY: 'This coupon is for existing users only',
  NOT_ELIGIBLE_USER: 'You are not eligible for this coupon',
  FIRST_ORDER_ONLY: 'This coupon is valid on first order only',
};

export interface ValidateCouponResponse {
  code: number;
  success: boolean;
  message: string;
  data: {
    valid: boolean;
    coupon: {
      code: string;
      name: string;
      discountType?: CouponDiscountType;
      discountValue?: number;
      freeAddonCount?: number | null;
      freeAddonMaxValue?: number | null;
      extraVoucherCount?: number | null;
      applicableMenuTypes?: ('MEAL_MENU' | 'ON_DEMAND_MENU')[];
    };
    discount: {
      type: string;
      value: number;
      amount: number;
    } | null;
    reason: CouponRejectionReason | null;
  };
}

// ============================================
// ORDER TYPES
// ============================================

export interface OrderItemAddon {
  addonId: string;
  quantity: number;
}

export interface OrderItem {
  menuItemId: string;
  quantity: number;
  addons?: OrderItemAddon[];
}

export interface CalculatePricingRequest {
  kitchenId: string;
  menuType: 'MEAL_MENU' | 'ON_DEMAND_MENU';
  mealWindow?: 'LUNCH' | 'DINNER';
  deliveryAddressId: string;
  /** Phase 6: authoritative DeliveryZone id resolved by HomeScreen via v2 match. */
  deliveryZoneId?: string;
  items: OrderItem[];
  voucherCount: number;
  couponCode?: string | null;
  // Phase 11.1 — opt in to applying the user's globalWallet against
  // the non-voucher portion. Server enforces voucher-paired-only.
  useWallet?: boolean;
}

export interface PricingItemAddon {
  name: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
}

export interface PricingItem {
  name: string;
  quantity: number;
  unitPrice: number;
  total: number;
  addons: PricingItemAddon[];
}

export interface PricingCharges {
  deliveryFee: number;
  serviceFee: number;
  packagingFee: number;
  handlingFee: number;
  platformFee: number;
  surgeFee: number;
  smallOrderFee: number;
  lateNightFee: number;
  taxAmount: number;
  taxBreakdown?: { taxType: string; rate: number; amount: number }[];
}

export interface VoucherCoverage {
  voucherCount: number;
  mainCoursesCovered: number;
  value: number;
}

export interface PricingDiscount {
  couponCode?: string;
  discountType?: CouponDiscountType;
  discountAmount?: number;
  addonDiscountAmount?: number;
  deliveryDiscount?: number;
  extraVouchersToIssue?: number;
  // Legacy fields for backward compatibility
  code?: string;
  type?: string;
  value?: number;
}

export interface BulkDiscount {
  tier?: { minMeals: number; type: string; value: number };
  discountType?: string;
  discountAmount?: number;
  addonDiscountAmount?: number;
  deliveryDiscount?: number;
  extraVouchersToIssue?: number;
  cashbackAmount?: number;
  suppressedCouponCode?: string | null;
}

export interface BulkNextTier {
  minMeals: number;
  type: string;
  value: number;
  mealsAway: number;
}

export interface PricingBreakdown {
  items: PricingItem[];
  subtotal: number;
  charges: PricingCharges;
  discount: PricingDiscount | null;
  // Bulk-quantity discount applied (null when none / coupon won), and the
  // next tier above this order's meal count for the "add N more" nudge.
  bulkDiscount?: BulkDiscount | null;
  bulkNextTier?: BulkNextTier | null;
  voucherCoverage: VoucherCoverage | null;
  grandTotal: number;
  amountToPay: number;
}

export interface VoucherEligibility {
  available: number;
  canUse: number;
  cutoffPassed: boolean;
  orderCutoffPassed?: boolean;
  canOrder?: boolean;
  cutoffInfo: {
    cutoffTime: string;
    voucherCutoffTime?: string;
    orderCutoffTime?: string;
    currentTime: string;
    message: string;
  };
}

export interface DistancePricing {
  distanceKm: number;
  computedDeliveryFee: number;
  appliedSourceLabel?: string;
  source?: {
    enabled?: boolean;
    baseFee?: number;
    baseFeeEnabled?: boolean;
    baseFreeUptoKm?: number;
    perKmAfterFree?: number;
  };
}

// Phase 8 — resolved distance-pricing breakdown returned alongside the pricing
// block (test-branch type, preserved during the main+test consolidation).
export interface CalculatePricingDistanceBlock {
  distanceKm: number | null;
  computedDeliveryFee: number;
  appliedSourceLabel: 'zone' | 'global' | 'flat';
  source: {
    enabled: boolean;
    baseFee: number;
    baseFeeEnabled: boolean;
    baseFreeUptoKm: number;
    perKmAfterFree: number;
  };
}

export interface CalculatePricingResponse {
  success: boolean;
  message: string;
  data: {
    breakdown: PricingBreakdown;
    /** Phase 8 — present whenever the backend resolved a delivery-pricing source. */
    distancePricing?: CalculatePricingDistanceBlock;
    voucherEligibility: VoucherEligibility;
  };
}

export interface CreateOrderRequest extends CalculatePricingRequest {
  specialInstructions?: string;
  deliveryNotes?: string;
  leaveAtDoor?: boolean;
  doNotContact?: boolean;
  confirmed?: boolean;
  paymentMethod:
    | 'UPI'
    | 'CARD'
    | 'WALLET'
    | 'NETBANKING'
    | 'VOUCHER_ONLY'
    | 'OTHER'
    | null;
}

export interface OrderVoucherUsage {
  voucherIds?: string[];
  voucherCount: number;
  mainCoursesCovered: number;
}

export type OrderStatus =
  | 'SCHEDULED'
  | 'PENDING_KITCHEN_ACCEPTANCE'
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'READY'
  | 'PICKED_UP'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED'
  | 'REJECTED'
  | 'FAILED';

export type PaymentStatus = 'PENDING' | 'PAID' | 'FAILED' | 'REFUNDED';

export interface OrderRating {
  stars: number;
  comment?: string;
  tags?: string[];
  ratedAt: string;
}

export interface KitchenSummary {
  _id: string;
  name: string;
  logo?: string;
  phone?: string;
}

export interface Order {
  _id: string;
  orderNumber: string;
  userId: string;
  kitchenId: string | KitchenSummary;
  menuType: 'MEAL_MENU' | 'ON_DEMAND_MENU';
  mealWindow?: 'LUNCH' | 'DINNER';
  items: {
    menuItemId: string;
    name: string;
    quantity: number;
    unitPrice: number;
    totalPrice: number;
    isMainCourse?: boolean; // True if this is a main course item (can be covered by voucher)
    addons?: {
      addonId: string;
      name: string;
      quantity: number;
      unitPrice: number;
      totalPrice: number;
    }[];
  }[];
  subtotal: number;
  charges: PricingCharges;
  discount?: {
    couponId?: string;
    couponCode?: string;
    discountType?: CouponDiscountType;
    discountAmount?: number;
    addonDiscountAmount?: number;
    deliveryDiscount?: number;
    extraVouchersIssued?: number;
  };
  grandTotal: number;
  voucherUsage?: OrderVoucherUsage;
  amountPaid: number;
  paymentStatus: PaymentStatus;
  paymentMethod: string;
  status: OrderStatus;
  statusDisplay?: string; // Human-readable status text (e.g., "Meal is being prepared")
  placedAt: string;
  deliveryAddress: {
    addressLine1: string;
    addressLine2?: string;
    landmark?: string;
    locality: string;
    city: string;
    pincode: string;
    contactName: string;
    contactPhone: string;
  };
  specialInstructions?: string;
  deliveryNotes?: string;
  leaveAtDoor?: boolean;
  doNotContact?: boolean;
  // Derived/added by backend based on leaveAtDoor — drives the OTP-vs-photo proof flow.
  requiresOTP?: boolean;
  // Set by rider when leaveAtDoor=true and the drop-off is captured.
  proofPhotoUrl?: string | null;
  // Set when the customer taps "I've Received It" in-app (doNotContact flow).
  customerConfirmedAt?: string | null;
  // Audit trail for how delivery was confirmed.
  deliveryConfirmedBy?: 'OTP' | 'PHOTO' | 'CUSTOMER_TAP' | 'AUTO' | null;
  estimatedDeliveryTime?: string;
  actualDeliveryTime?: string;
  rating?: OrderRating;
  canCancel?: boolean;
  canRate?: boolean;
  cancelledAt?: string;
  cancellationReason?: string;
  isAutoOrder?: boolean;
  orderSource?: 'DIRECT' | 'SCHEDULED' | 'AUTO_ORDER';
  scheduledFor?: string;
  distanceMetadata?: {
    distanceFromKitchenKm?: number;
    distanceFromKitchenMeters?: number;
    acceptanceZone?: 'AUTO_ACCEPT' | 'MANUAL_ACCEPT';
    kitchenAcceptanceDeadline?: string;
    kitchenResponseAt?: string;
    autoRejectedAt?: string;
    /** Phase 8 — formula-priced delivery fee snapshotted at placement. */
    computedDeliveryFee?: number;
    /** Phase 8 — which configuration level priced this order. */
    appliedSourceLabel?: 'zone' | 'global' | 'flat';
  };
  createdAt: string;
  updatedAt: string;
}

export interface CreateOrderResponse {
  success: boolean;
  message: string;
  data: {
    order: Order;
    cancelDeadline?: string;
    vouchersUsed: number;
    amountToPay: number;
    paymentRequired: boolean;
  };
}

export interface GetOrdersParams {
  status?: OrderStatus; // Single status value - backend doesn't support comma-separated values
  menuType?: 'MEAL_MENU' | 'ON_DEMAND_MENU';
  dateFrom?: string; // ISO 8601 date
  dateTo?: string; // ISO 8601 date
  page?: number; // Default: 1
  limit?: number; // Default: 20, max: 100
}

export interface GetOrdersResponse {
  success?: boolean;
  message?: string | boolean;
  data: {
    orders: Order[];
    activeOrders?: string[]; // IDs of active orders
    pagination: {
      page: number;
      limit: number;
      total: number;
      totalPages: number;
    };
  } | string;
  error?: {
    orders?: Order[];
    activeOrders?: string[];
    pagination?: {
      page: number;
      limit: number;
      total: number;
      totalPages: number;
    };
  };
}

export interface OrderTimelineEvent {
  status: string;
  timestamp: string;
  message?: string;
}

export interface DriverInfo {
  name: string;
  phone: string;
  vehicleNumber?: string;
  location?: {
    latitude: number;
    longitude: number;
  };
}

export interface OrderTrackingData {
  status: OrderStatus;
  statusMessage: string;
  timeline: OrderTimelineEvent[];
  driver: DriverInfo | null;
  estimatedDelivery: string | null;
  canContactDriver: boolean;
  canContactKitchen: boolean;
  order?: Order;
  deliveryOtp?: string | null; // OTP for delivery verification - only present when status is PICKED_UP or OUT_FOR_DELIVERY
}

export interface OrderTrackingResponse {
  success?: boolean;
  message?: string;
  data: OrderTrackingData;
  error?: {
    code?: string;
  };
}

// ============================================
// SUBSCRIPTION & VOUCHER TYPES
// ============================================

export type SubscriptionBadge = 'BEST_VALUE' | 'POPULAR' | 'FAMILY';

// Admin-entered coverage rules surfaced to the consumer (meal types, add-on value).
export interface PlanCoverageRules {
  includesAddons?: boolean;
  addonValuePerVoucher?: number;
  mealTypes?: ('LUNCH' | 'DINNER' | 'BOTH')[];
}

export interface SubscriptionPlan {
  _id: string;
  name: string;
  description: string;
  durationDays: number;
  vouchersPerDay: number;
  totalVouchers: number;
  price: number;
  originalPrice: number;
  // Free-text marketing label set in the admin panel (e.g. "POPULAR", "BEST SELLER").
  badge?: string;
  features: string[];
  displayOrder: number;
  applicableZoneIds?: string[];
  // GST on the voucher-pack purchase. taxRate is a fraction (0.05 = 5%).
  // taxAmount/basePrice/totalPayable are computed server-side so the client
  // can show a tax line + the correct amount to pay without recomputing.
  taxRate?: number;
  taxInclusive?: boolean;
  hsnCode?: string;
  taxAmount?: number;
  basePrice?: number;
  totalPayable?: number;
}

export interface PlanSnapshot {
  name: string;
  durationDays: number;
  vouchersPerDay: number;
  totalVouchers: number;
  price: number;
}

export type SubscriptionStatus = 'ACTIVE' | 'EXPIRED' | 'CANCELLED' | 'PAUSED';

// Auto-ordering types
export type MealWindowType = 'LUNCH' | 'DINNER';

export interface SkippedSlot {
  date: string;
  mealWindow: MealWindowType;
  reason?: string;
  skippedAt: string;
}

// Weekly schedule types
export type DayOfWeek = 'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday' | 'sunday';

export interface DayMealSchedule {
  lunch: boolean;  // REQUIRED: Backend will reject if missing
  dinner: boolean; // REQUIRED: Backend will reject if missing
}

export type WeeklySchedule = {
  [K in DayOfWeek]?: DayMealSchedule;
} | null;

export interface Subscription {
  _id: string;
  userId: string;
  planId:
    | string
    | {
        _id: string;
        name: string;
        durationDays?: number;
        badge?: SubscriptionBadge;
      };
  planSnapshot: PlanSnapshot;
  purchaseDate: string;
  startDate: string;
  endDate: string;
  totalVouchersIssued: number;
  vouchersUsed: number;
  vouchersRemaining?: number;
  daysRemaining?: number;
  voucherExpiryDate: string;
  status: SubscriptionStatus;
  amountPaid: number;
  paymentId?: string;
  paymentMethod?: string;
  cancelledAt?: string;
  cancellationReason?: string;
  refundAmount?: number;
  // Auto-ordering fields
  autoOrderingEnabled?: boolean;
  isPaused?: boolean;
  pausedUntil?: string;
  skippedSlots?: SkippedSlot[];
  defaultKitchenId?: string;
  defaultAddressId?: string;
  weeklySchedule?: WeeklySchedule;
  // Phase 11 — per-subscription global wallet. Credited by pack purchase,
  // debited by the auto-order cron. The consumer reads only `balance`; the
  // full transactions list lives on the backend.
  globalWallet?: {
    balance: number;
    totalDeposited: number;
    totalDeducted: number;
  };
  // Phase 11.1 — array of auto-order setups attached to this pack. Each
  // entry binds a delivery address + weekly schedule + thalisPerMeal +
  // addons + per-meal fees snapshot. The cron iterates this array.
  // Consumer reads `addressId` and `enabled` for guardrails (e.g. badging
  // addresses that already have a setup in the purchase picker).
  autoOrderSetups?: Array<{
    _id?: string;
    addressId: string;
    enabled?: boolean;
    mealWindows?: Array<'LUNCH' | 'DINNER'>;
    isPaused?: boolean;
    pausedUntil?: string | null;
  }>;
}

export type VoucherStatus =
  | 'AVAILABLE'
  | 'REDEEMED'
  | 'EXPIRED'
  | 'RESTORED'
  | 'CANCELLED';
export type VoucherMealType = 'LUNCH' | 'DINNER' | 'ANY';

export interface Voucher {
  _id: string;
  voucherCode: string;
  userId: string;
  subscriptionId: string;
  mealType: VoucherMealType;
  issuedDate: string;
  expiryDate: string;
  status: VoucherStatus;
  redeemedAt?: string;
  redeemedOrderId?: string;
  redeemedKitchenId?: string;
  redeemedMealWindow?: string;
  restoredAt?: string;
  restorationReason?: string;
}

export interface VoucherSummary {
  available: number;
  redeemed: number;
  expired: number;
  restored: number;
  total: number;
  cancelled?: number;
  // Canonical usable pool from the backend (available + restored, expiry-aware).
  usable?: number;
}

// Subscription API Response Types
export interface GetActivePlansResponse {
  success: boolean;
  message: string;
  data: {
    plans: SubscriptionPlan[];
  };
}

/**
 * Phase 11 — Auto-order setup form payload posted to the new
 * VoucherPurchaseScreen. Captured at purchase, snapshotted at
 * payment verify into Subscription.autoOrderSetup.
 */
export type DayName =
  | 'sunday' | 'monday' | 'tuesday' | 'wednesday'
  | 'thursday' | 'friday' | 'saturday';

export interface AutoOrderAddonRef {
  addonId: string;
  quantity: number;
}

export interface AutoOrderWeeklySchedule {
  [day: string]: { lunch: boolean; dinner: boolean };
}

export interface AutoOrderSetupForm {
  addressId: string;
  contactName: string;
  contactPhone: string;
  thalisPerMeal: number;
  mealWindows: Array<'LUNCH' | 'DINNER'>;
  weeklySchedule: AutoOrderWeeklySchedule;
  addons: {
    mode: 'EVERYDAY_SAME' | 'PER_DAY_DIFFERENT';
    everydaySame: AutoOrderAddonRef[];
    perDayDifferent?: { [day: string]: AutoOrderAddonRef[] };
  };
}

export interface DeliveryFeeBreakdown {
  // km from kitchen to delivery address (1-decimal precision)
  distKm: number | null;
  // which Phase 8 pricing tier applied
  source: 'zone' | 'global' | 'flat';
  // distance-pricing master flag — when false, baseFee is a flat charge
  formulaEnabled: boolean;
  baseFee: number;
  baseFeeEnabled: boolean;
  baseFreeUptoKm: number;
  perKmAfterFree: number;
  // km past the free radius (0 when within free)
  extraKm: number;
  // per-km charge for those extra km
  extraFee: number;
}

export interface PerMealFeesBreakdown {
  deliveryFee: number;
  platformFee: number;
  serviceFee: number;
  packagingFee: number;
  handlingFee: number;
  taxAmount: number;
  addonsCost: number;
  // Phase 11 — formula values behind the deliveryFee number; used by the
  // consumer to render a sub-line under "Delivery fee" explaining the math.
  deliveryBreakdown?: DeliveryFeeBreakdown;
  total: number;
}

// Phase 11 — the quote endpoint accepts EITHER planId (buying a new pack)
// OR subscriptionId (configuring auto-order on an existing pack). Exactly
// one must be supplied; the server-side xor() validator rejects both / neither.
export type AutoOrderPurchaseQuoteRequest =
  | (AutoOrderSetupForm & { planId: string; subscriptionId?: never })
  | (AutoOrderSetupForm & { subscriptionId: string; planId?: never });

export interface AutoOrderPurchaseQuoteResponse {
  success: boolean;
  message: string;
  data: {
    // Populated when quoting against a planId (new pack); null when quoting
    // against an existing subscription.
    plan: {
      id: string;
      name: string;
      price: number;
      totalVouchers: number;
      voucherValidityDays: number;
      // GST on the pack (echoed from the server-side computePlanTax).
      taxRate?: number;
      taxInclusive?: boolean;
      taxAmount?: number;
      basePrice?: number;
      totalPayable?: number;
    } | null;
    // Populated when quoting against a subscriptionId; null when quoting
    // against a planId.
    subscription: {
      id: string;
      planSnapshotName: string | null;
      vouchersRemaining: number;
      voucherExpiryDate: string;
    } | null;
    address: { id: string; city: string; locality: string; pincode: string; coords: { latitude: number; longitude: number } };
    kitchen: {
      id: string;
      name: string;
      // Recurring weekly off-days (lowercase day names, e.g. ['sunday']).
      // Quote math already excludes these — surfaced for the UI so the
      // schedule grid can grey/disable matching rows.
      closedDays: string[];
      // One-off date closures as 'YYYY-MM-DD' IST strings.
      closedDates: string[];
    };
    totalDeliveries: number;
    perWindowDeliveries: { lunch: number; dinner: number };
    perMealFees: { lunch: PerMealFeesBreakdown | null; dinner: PerMealFeesBreakdown | null };
    totalFeesPrepaid: number;
    // For subscriptionId quotes, grandTotal === totalFeesPrepaid (no pack price).
    grandTotal: number;
    snapshot: {
      sourceKitchenId: string | null;
      sourceDeliveryZoneId: string | null;
      appliedSourceLabel: 'zone' | 'global' | 'flat' | null;
      distanceFromKitchenKm: number | null;
    };
    computedAt: string;
    form: AutoOrderSetupForm;
  };
}

export interface PurchaseSubscriptionRequest {
  planId: string;
  // Razorpay verification triplet (production)
  razorpayOrderId?: string;
  razorpayPaymentId?: string;
  razorpaySignature?: string;
  // Dev mode fallback
  paymentId?: string;
  paymentMethod?: 'UPI' | 'CARD' | 'NETBANKING' | 'WALLET' | 'OTHER';
  // Phase 11 — optional auto-order setup branch
  autoOrderSetup?: AutoOrderSetupForm;
  expectedGrandTotal?: number;
}

export interface PurchaseSubscriptionResponse {
  success: boolean;
  message: string;
  data: {
    subscription: Subscription;
    vouchersIssued: number;
    voucherExpiryDate: string;
    autoOrderSetupApplied?: {
      addressId?: string;
      totalFeesPrepaid?: number;
      totalDeliveries?: number;
      walletCredited?: boolean;
      walletBalanceAfter?: number;
      error?: string;
      code?: string;
    } | null;
  };
}

export interface GetMySubscriptionsParams {
  status?: SubscriptionStatus;
  page?: number;
  limit?: number;
}

export interface ActiveSubscriptionSummary {
  _id: string;
  planName: string;
  vouchersRemaining: number;
  daysRemaining: number;
  expiryDate: string;
}

export interface GetMySubscriptionsResponse {
  success: boolean;
  message: string;
  data: {
    subscriptions: Subscription[];
    activeSubscription: ActiveSubscriptionSummary | null;
    totalVouchersAvailable: number;
    pagination: {
      total: number;
      page: number;
      limit: number;
      pages: number;
    };
  };
}

export interface CancelSubscriptionResponse {
  success: boolean;
  message: string;
  data: {
    subscription: Subscription;
    vouchersCancelled: number;
    refundEligible: boolean;
    refundAmount: number | null;
    refundReason: string;
  };
}

// Voucher API Response Types
export interface GetMyVouchersParams {
  status?: VoucherStatus;
  page?: number;
  limit?: number;
}

export interface GetMyVouchersResponse {
  success: boolean;
  message?: string;
  data: {
    vouchers: Voucher[];
    summary: VoucherSummary;
    pagination: {
      total: number;
      page: number;
      limit: number;
      pages: number;
    };
  };
}

export interface CheckVoucherEligibilityRequest {
  kitchenId: string;
  menuType: 'MEAL_MENU' | 'ON_DEMAND_MENU';
  mealWindow: 'LUNCH' | 'DINNER';
  mainCourseQuantity: number;
}

export interface VoucherCutoffInfo {
  isPastCutoff: boolean;
  cutoffTime: string;
  message: string;
}

export interface CheckVoucherEligibilityResponse {
  success: boolean;
  data: {
    canUseVoucher: boolean;
    availableVouchers: number;
    maxRedeemable: number;
    cutoffInfo?: VoucherCutoffInfo;
    reason?: string;
  };
}

// Voucher Balance Types (from consumer-checkout-api.md)
export interface VoucherBalance {
  total: number;
  available: number;
  redeemed: number;
  expired: number;
  restored: number;
  cancelled: number;
}

export interface ExpiringVouchers {
  count: number;
  date: string;
  daysRemaining: number;
}

export interface NextCutoff {
  mealWindow: 'LUNCH' | 'DINNER';
  cutoffTime: string;
  isPastCutoff: boolean;
  message: string;
}

export interface GetVoucherBalanceResponse {
  message: string;
  data: {
    balance: VoucherBalance;
    expiringNext: ExpiringVouchers | null;
    canRedeemToday: boolean;
    nextCutoff: NextCutoff;
  };
}

// ============================================
// AUTO-ORDERING API TYPES (Per-Address Multi-Config)
// ============================================

// Per-address auto-order config (from configs[] array)
export interface AutoOrderAddressConfig {
  _id: string;
  addressId: string;
  address: { addressLine1: string; city: string };
  enabled: boolean;
  weeklySchedule: WeeklySchedule;
  kitchen: { _id: string; name: string } | null;
  addons: Array<{
    addonId: string;
    name: string;
    price: number;
    quantity: number;
    isAvailable?: boolean;
  }>;
  thaliQuantity: number;
  isPaused: boolean;
  pausedUntil: string | null;
  skippedSlots: SkippedSlot[];
}

// GET /api/scheduling/auto-order/settings (no addressId) → all configs
export interface AutoOrderSettingsMultiResponse {
  success: boolean;
  message: string;
  data: {
    autoOrderingEnabled: boolean;
    isPaused: boolean;
    pausedUntil: string | null;
    skippedSlots: SkippedSlot[];
    configs: AutoOrderAddressConfig[];
  };
}

// GET /api/scheduling/auto-order/settings?addressId=X → single config
export interface AutoOrderSettingsSingleResponse {
  success: boolean;
  message: string;
  data: {
    autoOrderingEnabled: boolean;
    isPaused: boolean;
    config: AutoOrderAddressConfig;
  };
}

// PUT /api/scheduling/auto-order/settings
export interface UpdateAutoOrderConfigRequest {
  addressId: string;
  autoOrderingEnabled?: boolean;
  enabled?: boolean;
  kitchenId?: string | null;
  weeklySchedule?: WeeklySchedule;
  addons?: Array<{ addonId: string; quantity: number }>;
  thaliQuantity?: number;
}

export interface UpdateAutoOrderConfigResponse {
  success: boolean;
  message: string;
  data: {
    autoOrderingEnabled: boolean;
    config: AutoOrderAddressConfig;
  };
}

// POST /api/scheduling/auto-order/pause
export interface PauseAutoOrderRequest {
  addressId?: string; // Optional: omit for global pause
  pauseUntil?: string; // ISO date string
  pauseReason?: string; // Max 500 characters
}

export interface PauseAutoOrderResponse {
  success: boolean;
  message: string;
  data: {
    isPaused: boolean;
    pausedUntil: string | null;
    message: string;
  };
}

// POST /api/scheduling/auto-order/resume
export interface ResumeAutoOrderResponse {
  success: boolean;
  message: string;
  data: {
    isPaused: boolean;
    autoOrderingEnabled: boolean;
    message: string;
  };
}

// POST /api/scheduling/auto-order/skip-meal
export interface SkipMealRequest {
  addressId: string;
  date: string; // ISO date string - cannot be in the past
  mealWindow: MealWindowType;
  reason?: string; // Max 200 characters
  // Omit for a full skip (all thalis). A number N reduces that date's thali
  // count by N (partial skip).
  skipQuantity?: number;
}

export interface SkipMealResponse {
  success: boolean;
  message: string;
  data: {
    skippedSlot: {
      date: string;
      mealWindow: MealWindowType;
      reason: string | null;
      skippedQuantity?: number | null;
    };
    totalSkippedSlots: number;
  };
}

// POST /api/scheduling/auto-order/unskip-meal
export interface UnskipMealRequest {
  addressId: string;
  date: string; // ISO date string
  mealWindow: MealWindowType;
}

export interface UnskipMealResponse {
  success: boolean;
  message: string;
  data: {
    unskippedSlot: {
      date: string;
      mealWindow: MealWindowType;
    };
    totalSkippedSlots: number;
  };
}

// DELETE /api/scheduling/auto-order/config/:addressId
export interface DeleteAutoOrderConfigResponse {
  success: boolean;
  message: string;
}

// ─── Per-config auto-order prepaid wallet ────────────────────────────────

export interface AutoOrderWalletTransaction {
  type: 'DEPOSIT' | 'DEDUCTION' | 'REFUND_CREDIT';
  amount: number;
  orderId?: string;
  paymentTransactionId?: string;
  balanceBefore: number;
  balanceAfter: number;
  timestamp: string;
  note?: string;
}

export interface AutoOrderWalletRow {
  addressId: string;
  addressLabel: string;
  addressLine1: string;
  pincode: string;
  enabled: boolean;
  balance: number;
  totalDeposited: number;
  totalDeducted: number;
  transactions: AutoOrderWalletTransaction[];
  /** vouchersRemaining × per-order charge resolved for this address. */
  suggestedTopup: number;
}

export interface AutoOrderWalletsResponse {
  success: boolean;
  message: string;
  data: { wallets: AutoOrderWalletRow[] };
}

export interface SuggestedAutoOrderTopupResponse {
  success: boolean;
  message: string;
  data: { suggestedAmount: number };
}

export interface TopupAutoOrderWalletResponse {
  success: boolean;
  message: string;
  data: {
    razorpayOrderId: string;
    amount: number;
    amountRupees: number;
    key: string;
    expiresAt: string;
    suggestedTopup: number;
    currentBalance: number;
  };
}

// GET /api/scheduling/auto-order/schedule?addressId=X
export interface AutoOrderScheduleDay {
  date: string;
  dayName: string;
  lunch: { scheduled: boolean; skipped: boolean };
  dinner: { scheduled: boolean; skipped: boolean };
}

export interface AutoOrderScheduleResponse {
  success: boolean;
  message: string;
  data: {
    autoOrderingEnabled: boolean;
    isPaused: boolean;
    pausedUntil: string | null;
    configAddressId?: string;
    configEnabled?: boolean;
    configIsPaused?: boolean;
    schedule: AutoOrderScheduleDay[];
  };
}

/**
 * Helper function to extract kitchens from API response
 * Handles both old (single array) and new (separate arrays) response formats
 */
export const extractKitchensFromResponse = (
  response: AddressKitchensResponse | KitchensForZoneResponse
): KitchenInfo[] => {
  const data = response.data;

  // Handle new format with separate arrays
  if ('tiffsyKitchens' in data || 'partnerKitchens' in data) {
    const tiffsyKitchens = (data as any).tiffsyKitchens || [];
    const partnerKitchens = (data as any).partnerKitchens || [];
    return [...tiffsyKitchens, ...partnerKitchens];
  }

  // Handle old format with single array
  if ('kitchens' in data) {
    return (data as any).kitchens || [];
  }

  // Handle direct array format
  if (Array.isArray(data)) {
    return data;
  }

  return [];
};

// ============================================
// SCHEDULED MEAL TYPES
// ============================================

export interface ScheduledMealSlot {
  date: string;
  dayName: string;
  mealWindow: 'LUNCH' | 'DINNER';
  status: 'available' | 'cutoff_passed' | 'auto_order_active' | 'already_scheduled' | 'already_ordered' | 'not_serviceable' | 'no_kitchen' | 'kitchen_closed';
  reason: string | null;
}

export interface ScheduledMealPricingData {
  kitchen: { id: string; name: string; logo?: string };
  /** Phase 8 — present on responses from a Phase-8+ backend. */
  distancePricing?: CalculatePricingDistanceBlock;
  items: Array<{
    menuItemId: string;
    name: string;
    quantity: number;
    unitPrice: number;
    totalPrice: number;
    isMainCourse: boolean;
    addons: Array<{
      addonId: string;
      name: string;
      quantity: number;
      unitPrice: number;
      totalPrice: number;
    }>;
  }>;
  pricing: {
    subtotal: number;
    mainCoursesTotal: number;
    addonsTotal: number;
    charges: {
      deliveryFee: number;
      serviceFee: number;
      packagingFee: number;
      handlingFee: number;
      taxAmount: number;
      taxBreakdown: Array<{ taxType: string; rate: number; amount: number }>;
    };
    discount: {
      couponCode: string;
      discountType: string;
      discountAmount: number;
      addonDiscountAmount?: number;
      deliveryDiscount?: number;
      extraVouchersToIssue?: number;
    } | null;
    voucherCoverage?: {
      voucherCount: number;
      mainCoursesCovered: number;
      value: number;
      coversAddons: boolean;
    } | null;
    grandTotal: number;
    amountToPay: number;
    requiresPayment: boolean;
  };
}

export interface ScheduledMealOrderData {
  order: {
    id?: string;
    _id?: string;
    orderNumber: string;
    status: 'SCHEDULED' | 'PLACED';
    paymentStatus: 'PENDING' | 'PAID';
    mealWindow: 'LUNCH' | 'DINNER';
    scheduledFor: string;
    kitchen: { id: string; name: string };
    menuItem: { id: string; name: string };
    pricing: {
      subtotal: number;
      charges: {
        deliveryFee: number;
        serviceFee: number;
        packagingFee: number;
        handlingFee: number;
        taxAmount: number;
        taxBreakdown: any[];
      };
      discount: {
        couponCode: string;
        discountType: string;
        discountAmount: number;
        addonDiscountAmount?: number;
        deliveryDiscount?: number;
      } | null;
      voucherCoverage?: {
        voucherCount: number;
        mainCoursesCovered: number;
        value: number;
      } | null;
      grandTotal: number;
      amountToPay: number;
    };
  };
  paymentRequired: boolean;
}

export interface ScheduledMealListItem {
  _id: string;
  orderNumber: string;
  orderSource?: 'DIRECT' | 'SCHEDULED' | 'AUTO_ORDER';
  deliveryAddressId?: string;
  status: string;
  paymentStatus: string;
  mealWindow: 'LUNCH' | 'DINNER';
  menuType: string;
  scheduledFor: string;
  isScheduledMeal: boolean;
  voucherUsage?: { voucherCount: number; mainCoursesCovered: number };
  items: Array<{
    menuItemId: string;
    name: string;
    quantity: number;
    unitPrice: number;
    totalPrice: number;
    isMainCourse: boolean;
    addons: any[];
  }>;
  subtotal: number;
  charges: {
    deliveryFee: number;
    serviceFee: number;
    packagingFee: number;
    handlingFee: number;
    taxAmount: number;
  };
  grandTotal: number;
  amountPaid: number;
  kitchenId: { _id: string; name: string; logo?: string };
  deliveryAddress: {
    addressLine1: string;
    locality: string;
    city: string;
    pincode: string;
  };
  specialInstructions?: string;
  placedAt: string;
  createdAt: string;
}

export interface CancelScheduledMealData {
  orderId: string;
  orderNumber: string;
  refundInitiated: boolean;
  vouchersRestored?: number;
  warning?: string | null;
  // Present on a partial cancel (quantity reduced rather than full cancel).
  newQuantity?: number;
}

// Bulk scheduling types
export interface BulkSlotInput {
  date: string;      // ISO date YYYY-MM-DD
  mealWindow: 'LUNCH' | 'DINNER';
  quantity?: number; // number of thalis for this slot (default 1)
  addons?: Array<{ addonId: string; quantity: number }>;
}

export interface BulkSlotPricing {
  date: string;
  mealWindow: 'LUNCH' | 'DINNER';
  items: Array<{
    menuItemId: string;
    name: string;
    quantity: number;
    unitPrice: number;
    totalPrice: number;
    isMainCourse: boolean;
    addons: Array<{
      addonId: string;
      name: string;
      quantity: number;
      unitPrice: number;
      totalPrice: number;
    }>;
  }>;
  pricing: {
    subtotal: number;
    mainCoursesTotal: number;
    addonsTotal: number;
    charges: {
      deliveryFee: number;
      serviceFee: number;
      packagingFee: number;
      handlingFee: number;
      taxAmount: number;
    };
    discount?: {
      couponCode: string;
      discountType: string;
      discountAmount: number;
      addonDiscountAmount: number;
      deliveryDiscount: number;
      extraVouchersToIssue: number;
    } | null;
    voucherCoverage?: {
      voucherCount: number;
      mainCoursesCovered: number;
      value: number;
    } | null;
    grandTotal: number;
    amountToPay: number;
  };
}

export interface BulkPricingData {
  totalSlots: number;
  kitchen: { id: string; name: string };
  perSlotBreakdown: BulkSlotPricing[];
  summary: {
    totalSubtotal: number;
    totalAddons: number;
    totalCharges: number;
    totalDiscount: number;
    totalExtraVouchers: number;
    appliedCouponType?: string | null;
    vouchersApplied: number;
    voucherSavings: number;
    // Bulk-quantity discount aggregate across the batch (null when none).
    bulkDiscount?: {
      tier?: { minMeals: number; type: string; value: number };
      totalAmount: number;
      extraVouchers: number;
      cashbackAmount: number;
    } | null;
    totalAmountToPay: number;
  };
  vouchers: {
    available: number;
    toUse: number;
    remainingAfter: number;
  };
  // Next tier above the batch's total meals ("add N more meals to save").
  bulkNextTier?: BulkNextTier | null;
  // What the batch WOULD earn without the applied coupon (coupon blocks bulk).
  bulkPotential?: { tier: { minMeals: number; type: string; value: number }; estimatedValue: number } | null;
  conflicts: {
    duplicates: Array<{ date: string; mealWindow: string; existingOrderNumber: string }>;
    autoOrderConflicts: Array<{ date: string; mealWindow: string; reason: string }>;
  };
}

export interface BulkScheduleOrderItem {
  id: string;
  orderNumber: string;
  date: string;
  mealWindow: 'LUNCH' | 'DINNER';
  status: string;
  amountToPay: number;
}

export interface BulkScheduleResult {
  batchId: string;
  orders: BulkScheduleOrderItem[];
  totalOrders: number;
  paymentRequired: boolean;
  payment?: {
    razorpayOrderId: string;
    amount: number;
    amountRupees: number;
    key: string;
    currency: string;
    prefill: { name: string; contact: string; email?: string };
  };
}

// ============================================
// AUTO-ORDER ADDON TYPES
// ============================================

export interface AutoOrderAddonSlot {
  date: string;                // "YYYY-MM-DD"
  dayName: string;             // e.g. "Monday"
  mealWindow: 'LUNCH' | 'DINNER';
  addressId: string;
  isPaid: boolean;             // true if an existing PAID selection exists
  existingAddons: Array<{
    addonId: string;
    name: string;
    quantity: number;
    unitPrice: number;
    totalPrice: number;
  }>;
  addonsCost: number;          // cost of existing paid selection (0 if not paid)
}

export interface AutoOrderAddonPricingData {
  slots: Array<{
    date: string;
    mealWindow: string;
    addons: Array<{
      addonId: string;
      name: string;
      quantity: number;
      unitPrice: number;
      totalPrice: number;
    }>;
    addonsCost: number;
  }>;
  grandTotal: number;
  kitchenId: string;
}

class ApiService {
  private api: AxiosInstance;

  constructor() {
    this.api = axios.create({
      baseURL: BASE_URL,
      timeout: 10000,
      headers: {
        'Content-Type': 'application/json',
      },
    });

    // Local reference for use in interceptor arrow functions
    const api = this.api;

    // Request interceptor to add JWT auth token and log requests
    this.api.interceptors.request.use(
      async config => {
        // Proactively refresh if the stored token is within 5 minutes of expiry.
        // Skip the refresh endpoint itself to avoid recursion.
        const isRefreshCall = config.url === '/api/auth/token/refresh';
        if (!isRefreshCall && (await isTokenExpiringSoon())) {
          try {
            await refreshAuthToken(BASE_URL);
          } catch (e) {
            // Don't block the request — let it go out with the existing token.
            // The response interceptor handles 401 via the same singleton refresh.
          }
        }

        const token = await getAuthToken();
        if (token) {
          config.headers.Authorization = `Bearer ${token}`;
        }
        // App-version telemetry headers — backend records which app/version/platform
        // each user is on (throttled). Never block the request on a read failure.
        try {
          config.headers['X-App-Version'] = DeviceInfo.getVersion();
          config.headers['X-App-Type'] = 'consumer';
          config.headers['X-Platform'] = Platform.OS === 'ios' ? 'ios' : 'android';
          config.headers['X-Bundle-Version'] = runningBundleVersion;
        } catch {}
        // Log raw request
        console.log(`[API] ${config.method?.toUpperCase()} ${config.url}`);
        console.log('[API] Request:', JSON.stringify({
          url: (config.baseURL || '') + (config.url || ''),
          method: config.method?.toUpperCase(),
          data: config.data,
          params: config.params,
        }, null, 2));
        return config;
      },
      error => {
        console.log('[API] Request Error:', error);
        return Promise.reject(error);
      },
    );

    // Response interceptor for error handling and logging
    this.api.interceptors.response.use(
      response => {
        // Log raw response
        console.log(`[API] Response ${response.status}:`, JSON.stringify(response.data, null, 2));
        return response.data;
      },
      async error => {
        // Log error response
        console.log(`[API] Error ${error.response?.status}:`, JSON.stringify(error.response?.data, null, 2));

        // Handle 401 — attempt a single coalesced token refresh.
        // Don't try to refresh failures from the refresh endpoint itself.
        const isRefreshCall = error.config?.url === '/api/auth/token/refresh';
        if (
          error.response?.status === 401 &&
          error.config &&
          !error.config._retry &&
          !isRefreshCall
        ) {
          error.config._retry = true;
          try {
            const newToken = await refreshAuthToken(BASE_URL);
            error.config.headers.Authorization = `Bearer ${newToken}`;
            return api.request(error.config);
          } catch (refreshError: any) {
            if (
              refreshError instanceof AuthRefreshError &&
              refreshError.kind === 'auth'
            ) {
              // Definitive auth failure — session is gone, clear and notify UI.
              console.log('[API] Token refresh definitively rejected, clearing token');
              await clearAuthToken();
              authEvents.emitAuthExpired();
            } else {
              // Transient failure (network/5xx/timeout) — keep the token so the
              // user can retry. Just fail this individual request.
              console.log(
                '[API] Token refresh transient failure, keeping session:',
                refreshError?.message,
              );
            }
          }
        }

        if (error.response) {
          return Promise.reject(error.response.data);
        } else if (error.request) {
          return Promise.reject({
            success: false,
            message: 'Network error. Please check your connection.',
            data: { error: 'NETWORK_ERROR' },
          });
        } else {
          return Promise.reject({
            success: false,
            message: 'An unexpected error occurred.',
            data: { error: 'UNKNOWN_ERROR' },
          });
        }
      },
    );
  }

  // ============================================
  // AUTH ENDPOINTS (MSG91 OTP)
  // ============================================

  // Send OTP to phone number via MSG91
  async sendOTP(phone: string): Promise<{ success: boolean; message: string }> {
    return this.api.post('/api/auth/send-otp', { phone });
  }

  // Verify OTP and authenticate/sync user
  async verifyOTP(phone: string, otp: string): Promise<{
    success: boolean;
    message: string;
    data: {
      user: UserData | null;
      token?: string;
      expiresIn?: number;
      registrationToken?: string;
      isNewUser: boolean;
      isProfileComplete: boolean;
      approvalStatus?: string;
      rejectionReason?: string;
    };
  }> {
    return this.api.post('/api/auth/verify-otp', { phone, otp });
  }

  // Resend OTP via MSG91
  async resendOTP(phone: string, retryType?: 'text' | 'voice'): Promise<{ success: boolean; message: string }> {
    return this.api.post('/api/auth/resend-otp', { phone, retryType });
  }

  // Register new customer after OTP verification
  async registerUser(data: {
    name: string;
    email?: string;
    dietaryPreferences?: string[];
    referralCode?: string;
  }, registrationToken: string): Promise<RegisterUserResponse> {
    return this.api.post('/api/auth/otp/register', data, {
      headers: { Authorization: `Bearer ${registrationToken}` },
    });
  }

  // Refresh JWT token
  async refreshToken(): Promise<{
    success: boolean;
    data: { token: string; expiresIn: number };
  }> {
    return this.api.post('/api/auth/token/refresh', {});
  }

  // Update profile for existing users (call when sync returns isProfileComplete: false)
  async updateProfile(data: {
    name: string;
    email?: string;
    dietaryPreferences?: string[];
    profileImage?: string;
  }): Promise<UpdateProfileResponse> {
    return this.api.put('/api/auth/profile', data);
  }

  // Register FCM token for push notifications
  async registerFcmToken(data: {
    fcmToken: string;
    deviceType: 'ANDROID' | 'IOS';
    deviceId: string;
  }): Promise<FcmTokenResponse> {
    return this.api.post('/api/auth/fcm-token', data);
  }

  // Remove FCM token on logout
  async removeFcmToken(fcmToken: string): Promise<FcmTokenResponse> {
    return this.api.delete('/api/auth/fcm-token', { data: { fcmToken } });
  }

  // ============================================
  // ADDRESS ENDPOINTS
  // ============================================

  // Check if pincode is serviceable (no auth required)
  async checkServiceability(pincode: string): Promise<ZoneLookupResponse> {
    return this.api.get(`/api/zones/lookup/${pincode}`);
  }

  // Legacy serviceability check (POST method)
  async checkServiceabilityPost(
    pincode: string,
  ): Promise<ServiceabilityResponse> {
    return this.api.post('/api/customer/check-serviceability', { pincode });
  }

  // Get all addresses for the user
  async getAddresses(): Promise<GetAddressesResponse> {
    return this.api.get('/api/address');
  }

  // Get a single address by ID
  async getAddress(addressId: string): Promise<UpdateAddressResponse> {
    return this.api.get(`/api/address/${addressId}`);
  }

  // Create a new delivery address
  async createAddress(address: AddressData): Promise<CreateAddressResponse> {
    return this.api.post('/api/address', address);
  }

  // Update an existing address
  async updateAddress(
    addressId: string,
    address: Partial<AddressData>,
  ): Promise<UpdateAddressResponse> {
    return this.api.put(`/api/address/${addressId}`, address);
  }

  // Delete an address
  async deleteAddress(addressId: string): Promise<DeleteAddressResponse> {
    return this.api.delete(`/api/address/${addressId}`);
  }

  // Set an address as default
  async setDefaultAddress(addressId: string): Promise<UpdateAddressResponse> {
    return this.api.patch(`/api/address/${addressId}/default`, {});
  }

  // Get kitchens serving a specific address (authenticated)
  async getAddressKitchens(
    addressId: string,
    menuType?: 'MEAL_MENU' | 'ON_DEMAND_MENU',
  ): Promise<AddressKitchensResponse> {
    const params = menuType ? { menuType } : undefined;
    return this.api.get(`/api/address/${addressId}/kitchens`, { params });
  }

  /**
   * Phase 6: NEW discovery endpoint using the DeliveryZone model.
   * Returns kitchens with their matched zone + per-meal-window pricing.
   *
   * Parallel to getAddressKitchens during the cutover. When ready to
   * cut HomeScreen over, swap the call site to this method and read
   * pricing from kitchen.fees instead of kitchen-level config.
   */
  async getServiceableKitchensV2(
    addressId: string,
    mealWindow?: 'LUNCH' | 'DINNER',
  ): Promise<ServiceableKitchensV2Response> {
    const params = mealWindow ? { mealWindow } : undefined;
    return this.api.get(`/api/address/${addressId}/serviceable-kitchens-v2`, { params });
  }

  /**
   * GET /api/delivery-zones/by-coords?latitude=&longitude=&mealWindow=
   *
   * Public (no auth). Used by the GPS-bootstrap consumer flow where the user
   * has granted location but has no addressId yet. Same per-zone fees shape
   * as the v2 address endpoint.
   */
  async getKitchensByCoordsV2(
    latitude: number,
    longitude: number,
    mealWindow?: 'LUNCH' | 'DINNER',
  ): Promise<{
    success: boolean;
    message?: string;
    data: {
      count: number;
      kitchens: ServiceableKitchenV2[];
      debug?: Record<string, unknown>;
    };
  }> {
    const params: Record<string, string | number> = { latitude, longitude };
    if (mealWindow) params.mealWindow = mealWindow;
    return this.api.get('/api/delivery-zones/by-coords', { params });
  }

  // ============================================
  // ZONE & KITCHEN ENDPOINTS
  // ============================================

  // Get zone info by pincode (public, no auth)
  async getZoneByPincode(pincode: string): Promise<ZoneLookupFullResponse> {
    return this.api.get(`/api/zones/lookup/${pincode}`);
  }

  // Get all kitchens serving a zone (public, no auth)
  async getKitchensForZone(
    zoneId: string,
    menuType?: 'MEAL_MENU' | 'ON_DEMAND_MENU',
  ): Promise<KitchensForZoneResponse> {
    const params = menuType ? { menuType } : undefined;
    return this.api.get(`/api/kitchens/zone/${zoneId}`, { params });
  }

  // Get kitchen public details incl. server-computed whole-day closure state
  // (public, no auth)
  async getKitchenPublicDetails(kitchenId: string, mealWindow?: 'LUNCH' | 'DINNER'): Promise<{
    success: boolean;
    message?: string;
    data: {
      kitchen: {
        _id: string;
        name: string;
        closedDays?: string[];
        closedDates?: string[];
        isClosedToday?: boolean;
        closureReason?: string | null;
        capacity?: { capacity: number; used: number; remaining: number; soldOut: boolean };
      };
    };
  }> {
    return this.api.get(`/api/kitchens/${kitchenId}/public`, {
      params: mealWindow ? { mealWindow } : undefined,
    });
  }

  // ============================================
  // MENU ENDPOINTS
  // ============================================

  // Get complete menu for a kitchen (public, no auth)
  async getKitchenMenu(
    kitchenId: string,
    menuType?: 'MEAL_MENU' | 'ON_DEMAND_MENU',
  ): Promise<KitchenMenuResponse> {
    const params = menuType ? { menuType } : undefined;
    return this.api.get(`/api/menu/kitchen/${kitchenId}`, { params });
  }

  // Get meal menu for specific window (LUNCH/DINNER)
  async getMealMenu(
    kitchenId: string,
    mealWindow: 'LUNCH' | 'DINNER',
  ): Promise<{ success: boolean; data: MenuItem }> {
    return this.api.get(`/api/menu/kitchen/${kitchenId}/meal/${mealWindow}`);
  }

  // Legacy: Get home feed (deprecated - use new flow)
  async getHomeFeed(params?: {
    addressId?: string;
    kitchenId?: string;
  }): Promise<HomeFeedResponse> {
    return this.api.get('/api/customer/home', { params });
  }

  // ============================================
  // COUPON ENDPOINTS
  // ============================================

  // Get available coupons for the current user
  async getAvailableCoupons(
    params?: GetAvailableCouponsParams,
  ): Promise<GetAvailableCouponsResponse> {
    return this.api.get('/api/coupons/available', { params });
  }

  // Validate a coupon code for the current order context
  async validateCoupon(
    data: ValidateCouponRequest,
  ): Promise<ValidateCouponResponse> {
    return this.api.post('/api/coupons/validate', data);
  }

  // ============================================
  // LEGACY ENDPOINTS (for backward compatibility)
  // ============================================

  // Get customer profile status (deprecated - use syncUser)
  async getCustomerStatus() {
    return this.api.get('/api/auth/customer/status');
  }

  // Get comprehensive customer profile (deprecated - use syncUser)
  async getCustomerProfile() {
    return this.api.get('/api/auth/customer/profile');
  }

  // Complete customer onboarding (deprecated - use updateProfile)
  async completeOnboarding(data: {
    name: string;
    email?: string;
    dietaryPreferences?: {
      foodType?: 'VEG' | 'NON-VEG' | 'VEGAN';
      eggiterian?: boolean;
      jainFriendly?: boolean;
      dabbaType?: 'DISPOSABLE' | 'STEEL DABBA';
      spiceLevel?: 'HIGH' | 'MEDIUM' | 'LOW';
    };
  }) {
    return this.api.put('/api/auth/customer/onboarding', data);
  }

  // Request account deletion
  async deleteAccount() {
    return this.api.delete('/api/auth/customer/delete-account');
  }

  // ============================================
  // ORDER ENDPOINTS
  // ============================================

  // Calculate pricing for cart preview (validates items, checks voucher eligibility)
  async calculatePricing(
    data: CalculatePricingRequest,
  ): Promise<CalculatePricingResponse> {
    return this.api.post('/api/orders/calculate-pricing', data);
  }

  // Create a new order
  async createOrder(data: CreateOrderRequest): Promise<CreateOrderResponse> {
    return this.api.post('/api/orders', data);
  }

  // Get user's orders (with optional filters)
  async getMyOrders(params?: GetOrdersParams): Promise<GetOrdersResponse> {
    return this.api.get('/api/orders/my-orders', { params });
  }

  // Get single order details
  // Backend returns the order plus kitchen, statusTimeline, delivery, deliveryOtp,
  // vouchersUsed, couponApplied alongside it (see order.controller.js:840).
  async getOrder(orderId: string): Promise<{
    success: boolean;
    message: string;
    data: { order: Order } & Record<string, unknown>;
  }> {
    return this.api.get(`/api/orders/${orderId}`);
  }

  // Track order status and timeline
  async trackOrder(orderId: string): Promise<OrderTrackingResponse> {
    return this.api.get(`/api/orders/${orderId}/track`);
  }

  // Customer-side tap-to-confirm delivery. Used in the doNotContact flow when the rider
  // has arrived but doesn't want to call/SMS. Server validates the order is in
  // OUT_FOR_DELIVERY and (when required) that doNotContact is set on the order.
  async confirmDelivery(orderId: string): Promise<{
    success: boolean;
    message: string;
    data?: { order: Order };
  }> {
    return this.api.post(`/api/orders/${orderId}/confirm-delivery`, {
      method: 'CUSTOMER_TAP',
    });
  }

  // Cancel an order (if allowed by business rules)
  async cancelOrder(
    orderId: string,
    reason: string,
  ): Promise<{
    success: boolean;
    message: string;
    data?: {
      order: Order;
      refundInitiated: boolean;
      vouchersRestored: number;
      message: string;
    };
  }> {
    return this.api.patch(`/api/orders/${orderId}/customer-cancel`, { reason });
  }

  // Rate a delivered order
  async rateOrder(
    orderId: string,
    stars: number,
    comment?: string,
    tags?: string[],
  ): Promise<{
    success: boolean;
    message: string;
    data?: {
      order: Order;
    };
  }> {
    return this.api.post(`/api/orders/${orderId}/rate`, { stars, comment, tags });
  }

  // ============================================
  // SUBSCRIPTION ENDPOINTS
  // ============================================

  // Get all active subscription plans
  async getActivePlans(zoneId?: string): Promise<GetActivePlansResponse> {
    const params = zoneId ? { zoneId } : undefined;
    return this.api.get('/api/subscriptions/plans/active', { params });
  }

  // Purchase a subscription plan
  async purchaseSubscription(
    data: PurchaseSubscriptionRequest,
  ): Promise<PurchaseSubscriptionResponse> {
    return this.api.post('/api/subscriptions/purchase', data);
  }

  // Phase 11 — live quote for the new VoucherPurchaseScreen.
  // Stateless, debounce on the client; no DB writes.
  async getAutoOrderPurchaseQuote(
    data: AutoOrderPurchaseQuoteRequest,
  ): Promise<AutoOrderPurchaseQuoteResponse> {
    return this.api.post('/api/subscriptions/purchase/quote', data);
  }

  // Phase 11.1 — edit one specific entry in autoOrderSetups[].
  // addressId / thalisPerMeal / per-meal fees are locked at purchase.
  async updateAutoOrderSetup(
    subscriptionId: string,
    setupId: string,
    updates: {
      enabled?: boolean;
      weeklySchedule?: AutoOrderWeeklySchedule;
      mealWindows?: Array<'LUNCH' | 'DINNER'>;
    },
  ): Promise<{
    success: boolean;
    message: string;
    data: { autoOrderSetups: any[] };
  }> {
    return this.api.patch(
      `/api/subscriptions/${subscriptionId}/auto-order-setups/${setupId}`,
      updates,
    );
  }

  // Phase 11.1 — paginated wallet transaction history across all of the
  // user's subscriptions. Sorted newest first.
  async getWalletTransactions(params?: {
    limit?: number;
    offset?: number;
  }): Promise<{
    success: boolean;
    message: string;
    data: {
      currentBalance: number;
      total: number;
      offset: number;
      limit: number;
      transactions: Array<{
        subscriptionId: string;
        type: 'DEPOSIT' | 'DEDUCTION' | 'REFUND_CREDIT' | 'ADJUSTMENT';
        source: 'PACK_PURCHASE' | 'TOPUP' | 'AUTO_ORDER' | 'MANUAL' | 'MIGRATION';
        amount: number;
        orderId: string | null;
        balanceBefore: number;
        balanceAfter: number;
        timestamp: string;
        note: string | null;
      }>;
    };
  }> {
    return this.api.get('/api/subscriptions/wallet/transactions', { params });
  }

  // Phase 11.1 — one-shot live summary for HomeScreen pull-to-refresh.
  // Returns the live voucher count + total wallet balance in one call.
  async getWalletAndVoucherSummary(): Promise<{
    success: boolean;
    message: string;
    data: {
      usableVouchers: number;
      walletBalance: number;
      asOf: string;
    };
  }> {
    return this.api.get('/api/subscriptions/me/summary');
  }

  // Phase 11.1 — remove one specific entry from autoOrderSetups[].
  // Wallet balance is preserved (leftover stays in globalWallet).
  async deleteAutoOrderSetup(
    subscriptionId: string,
    setupId: string,
  ): Promise<{
    success: boolean;
    message: string;
    data: { autoOrderSetups: any[] };
  }> {
    return this.api.delete(
      `/api/subscriptions/${subscriptionId}/auto-order-setups/${setupId}`,
    );
  }

  // Get user's subscriptions
  async getMySubscriptions(
    params?: GetMySubscriptionsParams,
  ): Promise<GetMySubscriptionsResponse> {
    return this.api.get('/api/subscriptions/my-subscriptions', { params });
  }

  // Cancel a subscription
  async cancelSubscription(
    subscriptionId: string,
    reason?: string,
  ): Promise<CancelSubscriptionResponse> {
    return this.api.post(`/api/subscriptions/${subscriptionId}/cancel`, {
      reason,
    });
  }

  // ============================================
  // AUTO-ORDERING ENDPOINTS (Per-Address Multi-Config)
  // ============================================

  // Get all auto-order configs (dashboard view)
  async getAllAutoOrderConfigs(): Promise<AutoOrderSettingsMultiResponse> {
    console.log('[ApiService] getAllAutoOrderConfigs - Request');
    const response = await this.api.get('/api/scheduling/auto-order/settings');
    console.log('[ApiService] getAllAutoOrderConfigs - Response:', JSON.stringify(response, null, 2));
    return response;
  }

  // Get single auto-order config for a specific address
  async getAutoOrderConfigForAddress(addressId: string): Promise<AutoOrderSettingsSingleResponse> {
    console.log('[ApiService] getAutoOrderConfigForAddress - Request:', { addressId });
    const response = await this.api.get('/api/scheduling/auto-order/settings', { params: { addressId } });
    console.log('[ApiService] getAutoOrderConfigForAddress - Response:', JSON.stringify(response, null, 2));
    return response;
  }

  // Get 14-day schedule for a specific address
  async getAutoOrderSchedule(addressId: string): Promise<AutoOrderScheduleResponse> {
    console.log('[ApiService] getAutoOrderSchedule - Request:', { addressId });
    const response = await this.api.get('/api/scheduling/auto-order/schedule', { params: { addressId } });
    console.log('[ApiService] getAutoOrderSchedule - Response:', JSON.stringify(response, null, 2));
    return response;
  }

  // Create or update auto-order config for an address
  async updateAutoOrderConfig(
    data: UpdateAutoOrderConfigRequest,
  ): Promise<UpdateAutoOrderConfigResponse> {
    // Strip empty/falsy addressId so the backend doesn't reject it
    const payload = { ...data };
    if (!payload.addressId) {
      delete (payload as any).addressId;
    }
    console.log('[ApiService] updateAutoOrderConfig - Request:', { data: payload });
    const response = await this.api.put('/api/scheduling/auto-order/settings', payload);
    console.log('[ApiService] updateAutoOrderConfig - Response:', JSON.stringify(response, null, 2));
    return response;
  }

  // Pause auto-ordering (global or per-address)
  async pauseAutoOrder(
    data?: PauseAutoOrderRequest,
  ): Promise<PauseAutoOrderResponse> {
    console.log('[ApiService] pauseAutoOrder - Request:', { data: data || {} });
    const response = await this.api.post('/api/scheduling/auto-order/pause', data || {});
    console.log('[ApiService] pauseAutoOrder - Response:', JSON.stringify(response, null, 2));
    return response;
  }

  // Resume auto-ordering (global or per-address)
  async resumeAutoOrder(addressId?: string): Promise<ResumeAutoOrderResponse> {
    console.log('[ApiService] resumeAutoOrder - Request:', { addressId });
    const response = await this.api.post('/api/scheduling/auto-order/resume', addressId ? { addressId } : {});
    console.log('[ApiService] resumeAutoOrder - Response:', JSON.stringify(response, null, 2));
    return response;
  }

  // Delete an auto-order config for an address
  async deleteAutoOrderConfig(addressId: string): Promise<DeleteAutoOrderConfigResponse> {
    console.log('[ApiService] deleteAutoOrderConfig - Request:', { addressId });
    const response = await this.api.delete(`/api/scheduling/auto-order/config/${addressId}`);
    console.log('[ApiService] deleteAutoOrderConfig - Response:', JSON.stringify(response, null, 2));
    return response;
  }

  // Skip auto-ordering for a specific meal slot
  async skipMeal(
    data: SkipMealRequest,
  ): Promise<SkipMealResponse> {
    console.log('[ApiService] skipMeal - Request:', { data });
    const response = await this.api.post('/api/scheduling/auto-order/skip-meal', data);
    console.log('[ApiService] skipMeal - Response:', JSON.stringify(response, null, 2));
    return response;
  }

  // Remove a meal from skipped slots (re-enable auto-ordering for that slot)
  async unskipMeal(
    data: UnskipMealRequest,
  ): Promise<UnskipMealResponse> {
    console.log('[ApiService] unskipMeal - Request:', { data });
    const response = await this.api.post('/api/scheduling/auto-order/unskip-meal', data);
    console.log('[ApiService] unskipMeal - Response:', JSON.stringify(response, null, 2));
    return response;
  }

  // ============================================
  // VOUCHER ENDPOINTS
  // ============================================

  // Get voucher balance summary
  async getVoucherBalance(): Promise<GetVoucherBalanceResponse> {
    return this.api.get('/api/vouchers/balance');
  }

  // Get user's vouchers
  async getMyVouchers(
    params?: GetMyVouchersParams,
  ): Promise<GetMyVouchersResponse> {
    return this.api.get('/api/vouchers/my-vouchers', { params });
  }

  // Check voucher eligibility for an order
  async checkVoucherEligibility(
    data: CheckVoucherEligibilityRequest,
  ): Promise<CheckVoucherEligibilityResponse> {
    return this.api.post('/api/vouchers/check-eligibility', data);
  }

  // ============================================
  // CUSTOMER PROFILE ENDPOINTS
  // ============================================

  // Get current user profile
  async getProfile(): Promise<{
    message: string;
    data: { user: UserData };
  }> {
    return this.api.get('/api/customer/profile');
  }

  // Check if profile is complete
  async getProfileStatus(): Promise<{
    message: string;
    data: {
      isComplete: boolean;
      missingFields: string[];
      profile: UserData | null;
    };
  }> {
    return this.api.get('/api/customer/profile/status');
  }

  // Complete profile after signup
  async completeProfile(data: {
    name: string;
    email?: string;
    dietaryPreferences?: string[];
    referralCode?: string;
  }): Promise<{
    message: string;
    data: { user: UserData; referral?: { success: boolean; error?: string } };
  }> {
    return this.api.post('/api/customer/profile/complete', data);
  }

  // Update profile details (full update)
  async updateCustomerProfile(data: {
    name?: string;
    email?: string;
    dietaryPreferences?: string[];
    profileImage?: string;
  }): Promise<{
    message: string;
    data: { user: UserData };
  }> {
    return this.api.put('/api/customer/profile', data);
  }

  // Update only dietary preferences
  async updateDietaryPreferences(
    dietaryPreferences: string[],
  ): Promise<{
    message: string;
    data: { user: { _id: string; dietaryPreferences: string[] } };
  }> {
    return this.api.patch('/api/customer/profile/dietary-preferences', {
      dietaryPreferences,
    });
  }

  // Update profile image URL
  async updateProfileImage(profileImage: string): Promise<{
    message: string;
    data: { user: { _id: string; profileImage: string } };
  }> {
    return this.api.patch('/api/customer/profile/image', { profileImage });
  }

  // Delete account with confirmation
  async deleteAccountWithConfirmation(data: {
    reason?: string;
    confirmPhone: string;
  }): Promise<{
    message: string;
    data: null;
    error?: { code: string; activeOrderCount?: number };
  }> {
    return this.api.delete('/api/customer/profile', { data });
  }

  // Upload file to cloud storage
  async uploadFile(
    file: { uri: string; type: string; name: string },
    folder?: string,
  ): Promise<{
    message: string;
    data: {
      files: Array<{
        url: string;
        publicId: string;
        format: string;
        resourceType: string;
        bytes: number;
        width: number;
        height: number;
        createdAt: string;
      }>;
      count: number;
    };
  }> {
    const formData = new FormData();
    formData.append('file', {
      uri: file.uri,
      type: file.type,
      name: file.name,
    } as any);

    const url = folder ? `/api/upload?folder=${folder}` : '/api/upload';
    return this.api.post(url, formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });
  }

  // ============================================
  // PAYMENT ENDPOINTS
  // ============================================

  // Get Razorpay payment configuration
  async getPaymentConfig(): Promise<{
    success: boolean;
    message: string;
    data: {
      available: boolean;
      key: string | null;
      currency: string;
      provider: string;
    };
  }> {
    return this.api.get('/api/payment/config');
  }

  // Initiate payment for an order
  async initiateOrderPayment(orderId: string): Promise<{
    success: boolean;
    message: string;
    data: {
      razorpayOrderId: string;
      amount: number;
      currency: string;
      key: string;
      orderId: string;
      orderNumber: string;
      expiresAt: string;
      prefill: {
        name: string;
        contact: string;
        email?: string;
      };
    };
  }> {
    return this.api.post(`/api/payment/order/${orderId}/initiate`);
  }

  // Cancel an in-flight order payment (call when Razorpay modal is dismissed
  // or the SDK errors — flips the order to FAILED instantly).
  async cancelOrderPayment(orderId: string, reason?: string): Promise<{
    success: boolean;
    message: string;
    data?: { orderId: string; alreadyFailed?: boolean };
  }> {
    return this.api.post(`/api/payment/order/${orderId}/cancel`, { reason });
  }

  // Initiate payment for subscription purchase.
  // Phase 11 — optional `autoOrderSetup` bundles the customer's auto-order
  // preferences. The backend re-quotes and the Razorpay amount becomes
  // `plan.price + totalFeesPrepaid`. After verify, autoOrderSetup is written
  // onto the Subscription and globalWallet is credited.
  async initiateSubscriptionPayment(
    planId: string,
    autoOrderSetup?: AutoOrderSetupForm,
    couponCode?: string,
  ): Promise<{
    success: boolean;
    message: string;
    data: {
      razorpayOrderId: string;
      amount: number;
      currency: string;
      key: string;
      planId: string;
      planName: string;
      expiresAt: string;
      couponApplied?: {
        code: string;
        discountType: string;
        discountAmount: number;
        extraVouchers: number;
        packPayable: number;
      } | null;
      autoOrderSetupQuote?: {
        totalFeesPrepaid: number;
        totalDeliveries: number;
        grandTotal: number;
      } | null;
      prefill: {
        name: string;
        contact: string;
        email?: string;
      };
    };
  }> {
    return this.api.post('/api/payment/subscription/initiate', {
      planId,
      ...(autoOrderSetup ? { autoOrderSetup } : {}),
      ...(couponCode ? { couponCode } : {}),
    });
  }

  // Plan-purchase coupons shown on the voucher purchase screen.
  async getCouponsForPlan(planId: string): Promise<{
    success: boolean;
    message: string;
    data: { coupons: PlanCoupon[] };
  }> {
    return this.api.get(`/api/coupons/for-plan/${planId}`);
  }

  // Validate + price a coupon against a pack purchase. Same math as
  // initiate, so the previewed finalPayable equals the Razorpay charge.
  async validatePlanCoupon(couponCode: string, planId: string): Promise<{
    success: boolean;
    message: string;
    data: {
      valid: boolean;
      reason?: string;
      couponCode?: string;
      discountType?: string;
      discountAmount?: number;
      extraVouchers?: number;
      extraVoucherExpiryDays?: number;
      planPrice?: number;
      finalPayable?: number;
      taxAmount?: number;
    };
  }> {
    return this.api.post('/api/coupons/validate-plan', { couponCode, planId });
  }

  // Phase 11 — initiate payment to set up auto-order on an EXISTING
  // subscription. Charges per-meal fees only (no pack price). On verify,
  // Subscription.autoOrderSetup is written + globalWallet credited.
  async initiateAutoOrderSetupPayment(
    subscriptionId: string,
    autoOrderSetup: AutoOrderSetupForm,
  ): Promise<{
    success: boolean;
    message: string;
    data: {
      // Free-delivery path: backend applied the setup directly, no payment.
      requiresPayment?: boolean;
      applied?: boolean;
      razorpayOrderId?: string;
      amount?: number;
      currency?: string;
      key?: string;
      subscriptionId: string;
      autoOrderSetupQuote: {
        totalFeesPrepaid: number;
        totalDeliveries: number;
        grandTotal: number;
      };
      prefill?: { name: string; contact: string; email?: string };
    };
  }> {
    return this.api.post('/api/payment/auto-order-setup/initiate', {
      subscriptionId,
      autoOrderSetup,
    });
  }

  // Verify payment after Razorpay checkout
  async verifyPayment(data: {
    razorpayOrderId: string;
    razorpayPaymentId: string;
    razorpaySignature: string;
  }): Promise<{
    success: boolean;
    message: string;
    data: {
      success: boolean;
      status?: string;
      purchaseType?: 'ORDER' | 'SUBSCRIPTION' | 'AUTO_ORDER_SETUP' | 'AUTO_ORDER_WALLET_TOPUP';
      referenceId?: string;
      paymentId?: string;
      // Phase 11 — when the apply step fails but the auto-refund safety
      // net kicked in, the backend returns 200 with these fields. The
      // consumer shows a "payment refunded" popup, not a generic
      // "payment failed" toast.
      refunded?: boolean;
      refundAmount?: number;
      reason?: string;
    };
  }> {
    return this.api.post('/api/payment/verify', data);
  }

  // Get payment status by Razorpay order ID
  async getPaymentStatus(razorpayOrderId: string): Promise<{
    success: boolean;
    message: string;
    data: {
      razorpayOrderId: string;
      razorpayPaymentId: string | null;
      status: string;
      amount: number;
      amountRupees: number;
      paymentMethod: string | null;
      paidAt: string | null;
      failureReason: string | null;
      purchaseType: 'ORDER' | 'SUBSCRIPTION';
      referenceId: string;
    };
  }> {
    return this.api.get(`/api/payment/status/${razorpayOrderId}`);
  }

  // Get user's payment history
  async getPaymentHistory(params?: {
    status?: string;
    purchaseType?: 'ORDER' | 'SUBSCRIPTION';
    limit?: number;
    skip?: number;
  }): Promise<{
    success: boolean;
    message: string;
    data: {
      transactions: Array<{
        _id: string;
        razorpayOrderId: string;
        razorpayPaymentId: string | null;
        purchaseType: 'ORDER' | 'SUBSCRIPTION';
        referenceId?: string | null;
        status: string;
        amountRupees: number;
        amount?: number;
        paymentMethod: string | null;
        paidAt: string | null;
        createdAt: string;
        breakdown?: {
          subtotal?: number;
          tax?: number;
          autoOrderWalletTopup?: number;
          autoOrderSetupPrepaidFees?: number;
          [k: string]: number | undefined;
        };
        notes?: {
          planName?: string;
          totalVouchers?: number;
          durationDays?: number;
          vouchersPerDay?: number;
          autoOrderSetup?: { addressId?: string };
          autoOrderSetupQuote?: { totalFeesPrepaid?: number; totalDeliveries?: number };
          [k: string]: any;
        };
      }>;
      count: number;
    };
  }> {
    return this.api.get('/api/payment/history', { params });
  }

  // ===========================
  // NOTIFICATION ENDPOINTS
  // ===========================

  // Get all notifications with pagination
  async getNotifications(params?: {
    page?: number;
    limit?: number;
    unreadOnly?: boolean;
  }): Promise<{
    success: boolean;
    message: string;
    data: {
      notifications: Array<{
        _id: string;
        userId: string;
        type: string;
        title: string;
        body: string;
        data?: any;
        entityType?: string | null;
        entityId?: string | null;
        deliveryStatus: string;
        isRead: boolean;
        readAt: string | null;
        sentAt: string;
        createdAt: string;
        updatedAt: string;
      }>;
      unreadCount: number;
      pagination: {
        page: number;
        limit: number;
        total: number;
        pages: number;
      };
    };
  }> {
    return this.api.get('/api/notifications', { params });
  }

  // Get latest unread notification for popup
  async getLatestUnreadNotification(): Promise<{
    success: boolean;
    message: string;
    data: {
      notification: {
        _id: string;
        userId: string;
        type: string;
        title: string;
        body: string;
        data?: any;
        entityType?: string | null;
        entityId?: string | null;
        isRead: boolean;
        createdAt: string;
      } | null;
    };
  }> {
    return this.api.get('/api/notifications/latest-unread');
  }

  // Get unread notification count for badge
  async getUnreadNotificationCount(): Promise<{
    success: boolean;
    message: string;
    data: {
      count: number;
    };
  }> {
    return this.api.get('/api/notifications/unread-count');
  }

  // Mark notification as read
  async markNotificationAsRead(notificationId: string): Promise<{
    success: boolean;
    message: string;
  }> {
    return this.api.patch(`/api/notifications/${notificationId}/read`);
  }

  // Mark all notifications as read
  async markAllNotificationsAsRead(): Promise<{
    success: boolean;
    message: string;
    data: {
      updatedCount: number;
    };
  }> {
    return this.api.post('/api/notifications/mark-all-read');
  }

  // Delete notification
  async deleteNotification(notificationId: string): Promise<{
    success: boolean;
    message: string;
  }> {
    return this.api.delete(`/api/notifications/${notificationId}`);
  }

  // ============================================
  // CORPORATE MEALS ENDPOINTS
  // ============================================

  // My corporate home (linked corporate, plans, balances, cap usage)
  async getMyCorporate(): Promise<{
    success: boolean;
    message: string;
    data: {
      linked: boolean;
      corporate?: {
        id: string;
        name: string;
        code: string;
        status: string;
        lockedAddress: {
          addressLine1: string;
          addressLine2?: string;
          locality: string;
          city: string;
          pincode: string;
        };
        maxMealsPerWindow: number;
        // Recurring weekly off-days for the kitchen serving the locked office
        // address (e.g. ["sunday"]) — admin-configured on the Kitchen record.
        closedDays: string[];
      };
      plans?: CorporatePlan[];
      voucherBalance?: number;
      walletBalance?: number;
      capUsage?: {
        maxPerWindow: number;
        lunchUsedToday: number;
        dinnerUsedToday: number;
      };
      autoOrderSetup?: CorporateAutoOrderSetup | null;
      hasPurchasedAnyPack?: boolean;
    };
  }> {
    return this.api.get('/api/corporate/me');
  }

  // Link a corporate code to my account
  async linkCorporate(code: string): Promise<{ success: boolean; message: string; data: any }> {
    return this.api.post('/api/corporate/link', { code });
  }

  // Unlink my corporate
  async unlinkCorporate(): Promise<{ success: boolean; message: string }> {
    return this.api.delete('/api/corporate/link');
  }

  // Submit a "partner with us" lead
  async createCorporateLead(data: {
    companyName: string;
    contactName: string;
    contactPhone: string;
    contactEmail?: string;
    message?: string;
  }): Promise<{ success: boolean; message: string; data: { leadId: string } }> {
    return this.api.post('/api/corporate/leads', data);
  }

  // Initiate a corporate plan purchase (Razorpay; fulfilled on verify)
  async initiateCorporatePurchase(planId: string): Promise<{
    success: boolean;
    message: string;
    data: {
      paymentRequired: boolean;
      purchaseId?: string;
      quote: any;
      payment?: any;
    };
  }> {
    return this.api.post('/api/corporate/purchase/initiate', { planId });
  }

  // Read-only purchase quote (pack + GST + distance-tier per-meal fee stack +
  // prepaid total + grand total) for the purchase-screen summary.
  async getCorporatePurchaseQuote(planId: string): Promise<{
    success: boolean;
    message: string;
    data: { quote: CorporatePurchaseQuote };
  }> {
    return this.api.get(`/api/corporate/purchase/quote?planId=${encodeURIComponent(planId)}`);
  }

  // Place a corporate order for today
  async placeCorporateOrder(mealWindow: 'LUNCH' | 'DINNER', quantity: number): Promise<{
    success: boolean;
    message: string;
    data: { order: any };
  }> {
    return this.api.post('/api/corporate/orders', { mealWindow, quantity });
  }

  // Create my Corporate Meals auto-order setup. thalisPerMeal locks after
  // creation — delete + recreate to change it (same as the personal system).
  async createCorporateAutoOrderSetup(data: {
    weeklySchedule: WeeklySchedule;
    thalisPerMeal: number;
  }): Promise<{ success: boolean; message: string; data: { autoOrderSetup: CorporateAutoOrderSetup } }> {
    return this.api.post('/api/corporate/auto-order', data);
  }

  // Update enabled/weeklySchedule on my existing setup.
  async updateCorporateAutoOrderSetup(data: {
    enabled?: boolean;
    weeklySchedule?: WeeklySchedule;
  }): Promise<{ success: boolean; message: string; data: { autoOrderSetup: CorporateAutoOrderSetup } }> {
    return this.api.patch('/api/corporate/auto-order', data);
  }

  // Remove my setup (wallet/vouchers are untouched).
  async deleteCorporateAutoOrderSetup(): Promise<{ success: boolean; message: string }> {
    return this.api.delete('/api/corporate/auto-order');
  }

  // ============================================
  // SCHEDULED MEAL ENDPOINTS
  // ============================================

  // Get available slots for scheduling meals
  async getScheduledMealSlots(deliveryAddressId: string): Promise<{
    success: boolean;
    message: string;
    data: {
      slots: ScheduledMealSlot[];
      activeScheduledMeals: number;
      maxScheduledMeals: number;
    };
  }> {
    return this.api.get('/api/scheduling/slots', { params: { deliveryAddressId } });
  }

  // Get pricing preview for a scheduled meal
  async getScheduledMealPricing(data: {
    deliveryAddressId: string;
    mealWindow: string;
    scheduledDate?: string;
    items?: Array<{
      menuItemId: string;
      quantity: number;
      addons?: Array<{ addonId: string; quantity: number }>;
    }>;
    voucherCount?: number;
    couponCode?: string;
  }): Promise<{
    success: boolean;
    message: string;
    data: ScheduledMealPricingData;
  }> {
    return this.api.post('/api/scheduling/meals/pricing', data);
  }

  // Create a new scheduled meal
  async createScheduledMeal(data: {
    deliveryAddressId: string;
    mealWindow: string;
    scheduledDate?: string;
    items?: Array<{
      menuItemId: string;
      quantity: number;
      addons?: Array<{ addonId: string; quantity: number }>;
    }>;
    voucherCount?: number;
    couponCode?: string;
    specialInstructions?: string;
    deliveryNotes?: string;
    leaveAtDoor?: boolean;
    doNotContact?: boolean;
    /** Phase 6: authoritative DeliveryZone id from CartContext (matchedZoneId). */
    deliveryZoneId?: string;
  }): Promise<{
    success: boolean;
    message: string;
    data: ScheduledMealOrderData;
  }> {
    return this.api.post('/api/scheduling/meals', data);
  }

  // Get user's scheduled meals list
  async getMyScheduledMeals(params?: {
    page?: number;
    limit?: number;
    status?: string;
    deliveryAddressId?: string;
  }): Promise<{
    success: boolean;
    message: string;
    data: {
      meals: ScheduledMealListItem[];
      pagination: {
        page: number;
        limit: number;
        total: number;
        pages: number;
      };
    };
  }> {
    return this.api.get('/api/scheduling/meals', { params });
  }

  // Cancel a scheduled meal. When cancelQuantity is provided and below the
  // order's thali count, the backend reduces the quantity (partial cancel)
  // instead of cancelling the whole order.
  async cancelScheduledMeal(id: string, reason?: string, cancelQuantity?: number): Promise<{
    success: boolean;
    message: string;
    data: CancelScheduledMealData;
  }> {
    return this.api.patch(`/api/scheduling/meals/${id}/cancel`, { reason, cancelQuantity });
  }

  // Bulk scheduling - pricing preview.
  // `bulkOrder: true` switches the server into bulk-ORDER mode: exactly one
  // slot, many thalis, and the configured quantity/lead-time rules.
  async getBulkSchedulePricing(data: {
    deliveryAddressId: string;
    slots: BulkSlotInput[];
    vouchersToUse?: number;
    couponCode?: string;
    bulkOrder?: boolean;
    packagingOption?: string;
  }): Promise<{ success: boolean; message: string; data: BulkPricingData }> {
    return this.api.post('/api/scheduling/meals/bulk/pricing', data);
  }

  // Bulk scheduling - create orders (also the bulk-order create path)
  async createBulkScheduledMeals(data: {
    deliveryAddressId: string;
    slots: BulkSlotInput[];
    vouchersToUse?: number;
    couponCode?: string;
    specialInstructions?: string;
    leaveAtDoor?: boolean;
    doNotContact?: boolean;
    allowDuplicates?: boolean;
    allowAutoOrderConflict?: boolean;
    bulkOrder?: boolean;
    packagingOption?: string;
  }): Promise<{ success: boolean; message: string; data: BulkScheduleResult }> {
    return this.api.post('/api/scheduling/meals/bulk', data);
  }

  // Date + meal-window options a bulk order can be placed for, resolved
  // against the kitchen serving this address (closures, cutoffs, lead time).
  async getBulkOrderAvailability(deliveryAddressId: string): Promise<{
    success: boolean;
    message: string;
    data: BulkOrderAvailability;
  }> {
    return this.api.get('/api/scheduling/bulk-order/availability', {
      params: { deliveryAddressId },
    });
  }

  async createBulkCustomMenuRequest(data: {
    deliveryAddressId: string;
    kitchenId: string;
    serviceDate: string;
    mealWindow: 'LUNCH' | 'DINNER';
    quantity: number;
    requestText: string;
    packagingOption?: string;
  }): Promise<{ success: boolean; message: string; data: { request: { _id: string; status: string } } }> {
    return this.api.post('/api/scheduling/bulk-order/custom-menu-requests', data);
  }

  // ============================================
  // AUTO-ORDER ADDON ENDPOINTS
  // ============================================

  // Get all upcoming auto-order slots with existing paid selections.
  // Empty results include a `reason` code: NOT_ENABLED | NO_CONFIG | NO_UPCOMING
  // Error responses (404 from rejected Promise) carry `data.reason`: NO_SUBSCRIPTION | NO_CONFIG
  async getAutoOrderAddonSlots(addressId?: string): Promise<{
    success: boolean;
    message: string;
    data: {
      slots: AutoOrderAddonSlot[];
      totalSlots?: number;
      paidSlots?: number;
      reason?: 'NOT_ENABLED' | 'NO_CONFIG' | 'NO_UPCOMING';
    };
  }> {
    return this.api.get('/api/auto-order/addon-slots', { params: addressId ? { addressId } : {} });
  }

  // Calculate pricing for chosen slots + addons
  async getAutoOrderAddonPricing(data: {
    addressId: string;
    slots: Array<{ date: string; mealWindow: 'LUNCH' | 'DINNER'; addons: Array<{ addonId: string; quantity: number }> }>;
  }): Promise<{ success: boolean; message: string; data: AutoOrderAddonPricingData }> {
    return this.api.post('/api/auto-order/addon-pricing', data);
  }

  // Create selections + initiate Razorpay payment
  async createAutoOrderAddonSelections(data: {
    addressId: string;
    slots: Array<{ date: string; mealWindow: 'LUNCH' | 'DINNER'; addons: Array<{ addonId: string; quantity: number }> }>;
  }): Promise<{
    success: boolean;
    message: string;
    data: {
      batchId: string;
      paymentRequired: boolean;
      slotsActivated?: number;
      payment?: {
        razorpayOrderId: string;
        amount: number;
        amountRupees: number;
        key: string;
        expiresAt: string;
      };
    };
  }> {
    return this.api.post('/api/auto-order/addon-selections', data);
  }

  // Verify Razorpay payment and activate selections
  async verifyAutoOrderAddonPayment(data: {
    batchId: string;
    razorpayOrderId: string;
    razorpayPaymentId: string;
    razorpaySignature: string;
  }): Promise<{ success: boolean; message: string; data: { success: boolean; slotsActivated: number } }> {
    return this.api.post('/api/auto-order/addon-selections/verify-payment', data);
  }

  // =============================================
  // REFERRAL ENDPOINTS
  // =============================================

  // Get or generate referral code
  async getMyReferralCode(): Promise<{
    success: boolean;
    message: string;
    data: { code: string };
  }> {
    return this.api.get('/api/referrals/my-code');
  }

  // Get referral stats
  async getMyReferralStats(): Promise<{
    success: boolean;
    message: string;
    data: {
      referralCode: string;
      isReferred: boolean;
      totalReferred: number;
      totalConverted: number;
      totalVouchersEarned: number;
      currentMilestone: { name: string; referralCount: number } | null;
      nextMilestone: { name: string; referralCount: number; remaining: number } | null;
      referrals: Array<{
        _id: string;
        refereeName: string;
        refereePhone: string | null;
        status: string;
        createdAt: string;
        conversionDate?: string;
        referrerReward?: { voucherCount: number };
      }>;
    };
  }> {
    return this.api.get('/api/referrals/my-stats');
  }

  // Validate a referral code
  async validateReferralCode(code: string): Promise<{
    success: boolean;
    message: string;
    data: { valid: boolean; referrerName?: string; reason?: string };
  }> {
    return this.api.post('/api/referrals/validate-code', { code });
  }

  // Apply a referral code
  async applyReferralCode(code: string): Promise<{
    success: boolean;
    message: string;
    data: { applied: boolean; referralId?: string };
  }> {
    return this.api.post('/api/referrals/apply-code', { code });
  }

  // Get shareable content
  async getShareContent(): Promise<{
    success: boolean;
    message: string;
    data: { message: string; code: string };
  }> {
    return this.api.get('/api/referrals/share-content');
  }

  // ============================================
  // APP CONFIG / FORCE-UPDATE GATE
  // ============================================

  // Public app config used to decide whether a force/soft update is required.
  // Goes through the shared axios instance so it targets the same backend as
  // every other call (no separate BASE_URL wiring needed).
  async getAppConfig(platform: 'android' | 'ios'): Promise<{
    success: boolean;
    message: string;
    data: {
      platform: 'android' | 'ios';
      forceUpdate: boolean;
      message: string;
      minVersion: string;
      latestVersion: string;
      storeUrl: string;
      promo: PromoConfig | null;
      // Absent on older backends — callers must tolerate undefined.
      bulkTiers?: BulkTierConfig[];
      bulkOrder?: BulkOrderLimits | null;
      operationalLimits?: {
        normalOrderMaxThalis: number;
        kitchenMealWindowCapacity: number;
        bulkCustomMenuThreshold: number;
        adminOrderCalendarDaysAhead: number;
      } | null;
    };
  }> {
    return this.api.get('/api/app/config', { params: { platform, app: 'consumer' } });
  }

  // OTA JS-bundle manifest (react-native-ota-hot-update). Goes through the same
  // axios instance, so it targets the same backend + sends the version headers.
  async getOtaManifest(platform: 'android' | 'ios'): Promise<{
    success: boolean;
    message: string;
    data: {
      app: string;
      platform: 'android' | 'ios';
      version: number;
      downloadUrl: string | null;
      targetNativeVersion: string | null;
      mandatory: boolean;
    };
  }> {
    return this.api.get('/api/ota/manifest', { params: { platform, app: 'consumer' } });
  }
}

export default new ApiService();
