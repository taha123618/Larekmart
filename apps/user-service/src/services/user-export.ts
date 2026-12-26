type DateLike = Date | string;

export interface UserExportProfileSource {
  id?: string;
  firstName?: string | null;
  lastName?: string | null;
  displayName?: string | null;
  avatarUrl?: string | null;
  avatarMediaId?: string | null;
  dateOfBirth?: DateLike | null;
  gender?: string | null;
  bio?: string | null;
  metadata?: unknown;
  createdAt?: DateLike;
  updatedAt?: DateLike;
}

export interface UserExportAddressSource {
  id?: string;
  type?: string;
  label?: string | null;
  recipientName?: string;
  phone?: string;
  addressLine1?: string;
  addressLine2?: string | null;
  city?: string;
  state?: string;
  postalCode?: string;
  country?: string;
  isDefault?: boolean;
  createdAt?: DateLike;
  updatedAt?: DateLike;
}

export interface UserExportPreferencesSource {
  id?: string;
  preferredLanguage?: string;
  currency?: string;
  timezone?: string;
  marketingEmail?: boolean;
  marketingSms?: boolean;
  pushNotifications?: boolean;
  productRecommendations?: boolean;
  metadata?: unknown;
  createdAt?: DateLike;
  updatedAt?: DateLike;
}

export interface UserExportSettingsSource {
  id?: string;
  twoFactorPrompt?: boolean;
  profileVisibility?: string;
  orderUpdatesEmail?: boolean;
  orderUpdatesSms?: boolean;
  metadata?: unknown;
  createdAt?: DateLike;
  updatedAt?: DateLike;
}

export interface UserExportSource {
  id: string;
  authUserId: string;
  email: string;
  phone?: string | null;
  status: string;
  isSeller?: boolean;
  createdAt: DateLike;
  updatedAt: DateLike;
  profile?: UserExportProfileSource | null;
  addresses?: UserExportAddressSource[];
  preferences?: UserExportPreferencesSource | null;
  settings?: UserExportSettingsSource | null;
}

function toIso(value: DateLike | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value.toISOString() : value;
}

/**
 * Builds a GDPR Art. 15/20 self-service export from user-service-owned data.
 * Fields are picked explicitly so internal-only columns never leak into exports.
 */
export function buildUserDataExport(source: UserExportSource) {
  const profile = source.profile ?? null;
  const preferences = source.preferences ?? null;
  const settings = source.settings ?? null;

  return {
    exportedAt: new Date().toISOString(),
    regulation: "GDPR Art. 15 (access) / Art. 20 (portability)",
    format: "json" as const,
    scope: {
      included: [
        "account",
        "profile",
        "addresses",
        "preferences",
        "settings",
      ],
      excluded: [
        "orders",
        "payments",
        "cart",
        "wishlist",
        "reviews",
        "support_tickets",
        "chat",
        "returns",
        "analytics",
      ],
      note: "This export contains personal data owned by user-service. Data held by other Larekmart services is available via their authenticated API endpoints. Financial records may be retained where legally required.",
    },
    account: {
      userId: source.id,
      authUserId: source.authUserId,
      email: source.email,
      phone: source.phone ?? null,
      status: source.status,
      isSeller: source.isSeller ?? false,
      createdAt: toIso(source.createdAt),
      updatedAt: toIso(source.updatedAt),
    },
    profile: profile
      ? {
          id: profile.id ?? null,
          firstName: profile.firstName ?? null,
          lastName: profile.lastName ?? null,
          displayName: profile.displayName ?? null,
          avatarUrl: profile.avatarUrl ?? null,
          avatarMediaId: profile.avatarMediaId ?? null,
          dateOfBirth: toIso(profile.dateOfBirth),
          gender: profile.gender ?? null,
          bio: profile.bio ?? null,
          metadata: profile.metadata ?? null,
          createdAt: toIso(profile.createdAt),
          updatedAt: toIso(profile.updatedAt),
        }
      : null,
    addresses: (source.addresses ?? []).map((address) => ({
      id: address.id ?? null,
      type: address.type ?? null,
      label: address.label ?? null,
      recipientName: address.recipientName ?? null,
      phone: address.phone ?? null,
      addressLine1: address.addressLine1 ?? null,
      addressLine2: address.addressLine2 ?? null,
      city: address.city ?? null,
      state: address.state ?? null,
      postalCode: address.postalCode ?? null,
      country: address.country ?? null,
      isDefault: address.isDefault ?? false,
      createdAt: toIso(address.createdAt),
      updatedAt: toIso(address.updatedAt),
    })),
    preferences: preferences
      ? {
          id: preferences.id ?? null,
          preferredLanguage: preferences.preferredLanguage ?? null,
          currency: preferences.currency ?? null,
          timezone: preferences.timezone ?? null,
          marketingEmail: preferences.marketingEmail ?? null,
          marketingSms: preferences.marketingSms ?? null,
          pushNotifications: preferences.pushNotifications ?? null,
          productRecommendations: preferences.productRecommendations ?? null,
          metadata: preferences.metadata ?? null,
          createdAt: toIso(preferences.createdAt),
          updatedAt: toIso(preferences.updatedAt),
        }
      : null,
    settings: settings
      ? {
          id: settings.id ?? null,
          twoFactorPrompt: settings.twoFactorPrompt ?? null,
          profileVisibility: settings.profileVisibility ?? null,
          orderUpdatesEmail: settings.orderUpdatesEmail ?? null,
          orderUpdatesSms: settings.orderUpdatesSms ?? null,
          metadata: settings.metadata ?? null,
          createdAt: toIso(settings.createdAt),
          updatedAt: toIso(settings.updatedAt),
        }
      : null,
  };
}
