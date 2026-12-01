import { NativeModules, Platform } from 'react-native';
import { AppStorage } from '../lib/storage';
import { supabase, isSupabaseConfigured } from '../lib/supabase';
import { FriendContact } from '../features/contacts/useContactsStore';
import { Trip } from '../types/database';

const { SplitOcr } = NativeModules;

const AVATAR_PALETTE = [
  '#6366F1',
  '#EC4899',
  '#10B981',
  '#F59E0B',
  '#8B5CF6',
  '#3B82F6',
  '#14B8A6',
  '#F97316',
];

export function getShareAvatarColor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  return AVATAR_PALETTE[Math.abs(hash) % AVATAR_PALETTE.length];
}

export function filterGroupTrips(trips: Trip[]): Trip[] {
  const seen = new Set<string>();
  return trips.filter(t => {
    if (
      t.trip_type === 'friend_split' ||
      t.trip_type === 'personal' ||
      (t as any).is_friend_split ||
      t.name.toLowerCase().startsWith('split with ') ||
      t.name.toLowerCase().includes('personal expenses')
    ) {
      return false;
    }
    if (seen.has(t.id)) return false;
    seen.add(t.id);
    return true;
  });
}

export interface RecentActivityMaps {
  tripLastExpenseAt: Record<string, number>;
  friendLastExpenseAt: Record<string, number>;
}

/**
 * Scans cached trip details, in-memory store expenses, and optionally Supabase
 * to compute the latest expense timestamps per trip and per friend.
 */
export async function computeRecentActivityMaps(params: {
  trips: Trip[];
  storeExpenses?: any[];
  userId?: string | null;
  includeRemote?: boolean;
}): Promise<RecentActivityMaps> {
  const { trips, storeExpenses = [], userId, includeRemote = false } = params;
  const nextTripTs: Record<string, number> = {};
  const nextFriendTs: Record<string, number> = {};

  const recordFriendTs = (key: string | undefined | null, ts: number) => {
    if (!key || !ts) return;
    const normalized = key.trim().toLowerCase();
    if (!normalized) return;
    if (!nextFriendTs[normalized] || ts > nextFriendTs[normalized]) {
      nextFriendTs[normalized] = ts;
    }
  };

  const recordExpenseForTrip = (trip: any, exp: any, cachedMembers: any[]) => {
    const ts = Date.parse(exp?.created_at || exp?.date || '');
    if (!Number.isFinite(ts) || ts <= 0) return;
    if (!nextTripTs[trip.id] || ts > nextTripTs[trip.id]) {
      nextTripTs[trip.id] = ts;
    }

    const is1on1 =
      trip.trip_type === 'friend_split' ||
      Boolean(trip.is_friend_split) ||
      (typeof trip.name === 'string' && trip.name.toLowerCase().startsWith('split with '));

    if (is1on1) {
      recordFriendTs(`trip:${trip.id}`, ts);
      if (trip.friend_id) recordFriendTs(`profile:${trip.friend_id}`, ts);
      if (trip.name?.toLowerCase().startsWith('split with ')) {
        recordFriendTs(`name:${trip.name.slice('split with '.length).trim()}`, ts);
      }
    }

    for (const m of cachedMembers) {
      if (m?.profile_id) recordFriendTs(`profile:${m.profile_id}`, ts);
      if (m?.phone_number) {
        const digits = String(m.phone_number).replace(/\D/g, '').slice(-10);
        if (digits) recordFriendTs(`phone:${digits}`, ts);
      }
      if (is1on1 && m?.display_name) {
        recordFriendTs(`name:${m.display_name}`, ts);
      }
    }
  };

  await Promise.all(
    trips.slice(0, 60).map(async t => {
      try {
        const raw = await AppStorage.getItem(`@splityourtrip_local_details_${t.id}`);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        const cachedMembers = Array.isArray(parsed?.members) ? parsed.members : [];
        const cachedExpenses = Array.isArray(parsed?.expenses) ? parsed.expenses : [];
        for (const exp of cachedExpenses) {
          recordExpenseForTrip(t, exp, cachedMembers);
        }
      } catch {}
    })
  );

  for (const exp of storeExpenses) {
    const trip = trips.find(t => t.id === exp.trip_id);
    if (trip) {
      recordExpenseForTrip(trip, exp, []);
    }
  }

  if (includeRemote && isSupabaseConfigured && trips.length > 0 && userId) {
    try {
      const tripIds = trips.slice(0, 40).map(t => t.id);
      const { data: recentRows } = await supabase
        .from('expenses')
        .select('trip_id, created_at, date')
        .in('trip_id', tripIds)
        .order('created_at', { ascending: false })
        .limit(60);

      if (Array.isArray(recentRows)) {
        for (const row of recentRows) {
          const trip = trips.find(t => t.id === row.trip_id);
          if (trip) {
            recordExpenseForTrip(trip, row, []);
          }
        }
      }
    } catch {}
  }

  return {
    tripLastExpenseAt: nextTripTs,
    friendLastExpenseAt: nextFriendTs,
  };
}

export function lookupFriendLastExpenseMs(
  contact: FriendContact,
  friendLastExpenseAt: Record<string, number>
): number {
  let best = 0;
  const checkKey = (key: string) => {
    const ts = friendLastExpenseAt[key.toLowerCase()] || 0;
    if (ts > best) best = ts;
  };
  if (contact.defaultTripId) checkKey(`trip:${contact.defaultTripId}`);
  if (contact.profileId) checkKey(`profile:${contact.profileId}`);
  if (contact.phoneNumber) {
    const digits = contact.phoneNumber.replace(/\D/g, '').slice(-10);
    if (digits) checkKey(`phone:${digits}`);
  }
  if (contact.name) checkKey(`name:${contact.name.trim()}`);
  return best;
}

export function pickTopRecentTrips(
  groupTrips: Trip[],
  tripLastExpenseAt: Record<string, number>,
  limit = 2
): Trip[] {
  return [...groupTrips]
    .sort((a, b) => {
      const aTs = Math.max(
        tripLastExpenseAt[a.id] || 0,
        Date.parse((a as any).updated_at || a.created_at || '') || 0
      );
      const bTs = Math.max(
        tripLastExpenseAt[b.id] || 0,
        Date.parse((b as any).updated_at || b.created_at || '') || 0
      );
      return bTs - aTs;
    })
    .slice(0, limit);
}

export function pickTopRecentFriends(
  contacts: FriendContact[],
  friendLastExpenseAt: Record<string, number>,
  limit = 2
): FriendContact[] {
  return [...contacts]
    .map(contact => ({
      contact,
      expenseMs: lookupFriendLastExpenseMs(contact, friendLastExpenseAt),
      msgMs: Date.parse(contact.lastMessageAt || '') || 0,
      hasDefaultTrip: contact.defaultTripId ? 1 : 0,
    }))
    .sort((a, b) => {
      if ((b.expenseMs > 0 ? 1 : 0) !== (a.expenseMs > 0 ? 1 : 0)) {
        return (b.expenseMs > 0 ? 1 : 0) - (a.expenseMs > 0 ? 1 : 0);
      }
      if (b.expenseMs !== a.expenseMs) return b.expenseMs - a.expenseMs;
      if (b.msgMs !== a.msgMs) return b.msgMs - a.msgMs;
      return b.hasDefaultTrip - a.hasDefaultTrip;
    })
    .slice(0, limit)
    .map(item => item.contact);
}

/**
 * Publishes up to 2 recent expense-shared friends and 2 latest trips as native
 * Android Direct Share targets (ShortcutManagerCompat) for the phone's Share Drawer.
 */
export async function syncAndroidShareShortcuts(params: {
  trips: Trip[];
  contacts: FriendContact[];
  storeExpenses?: any[];
  userId?: string | null;
}): Promise<number> {
  if (Platform.OS !== 'android' || !SplitOcr?.syncShareShortcuts) {
    return 0;
  }
  try {
    const { trips, contacts, storeExpenses = [], userId } = params;
    const { tripLastExpenseAt, friendLastExpenseAt } = await computeRecentActivityMaps({
      trips,
      storeExpenses,
      userId,
      includeRemote: false,
    });

    const groupTrips = filterGroupTrips(trips);
    const topFriends = pickTopRecentFriends(contacts, friendLastExpenseAt, 2);
    const topTrips = pickTopRecentTrips(groupTrips, tripLastExpenseAt, 2);

    const payload = [
      ...topFriends.map(friend => ({
        id: `direct_friend_${friend.id}`,
        kind: 'friend',
        targetId: friend.id,
        title: friend.name,
        tripId: friend.defaultTripId || '',
        phone: friend.phoneNumber || '',
        profileId: friend.profileId || '',
        colorHex: getShareAvatarColor(friend.name || 'Friend'),
      })),
      ...topTrips.map(trip => ({
        id: `direct_trip_${trip.id}`,
        kind: 'trip',
        targetId: trip.id,
        title: trip.name,
        tripId: trip.id,
        phone: '',
        profileId: '',
        colorHex: '#2B2F36',
      })),
    ];

    const count = await SplitOcr.syncShareShortcuts(JSON.stringify(payload));
    return typeof count === 'number' ? count : 0;
  } catch (err) {
    console.log('[shareShortcutsService] Error syncing Android Direct Share shortcuts:', err);
    return 0;
  }
}
