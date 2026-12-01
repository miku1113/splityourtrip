import 'react-native-url-polyfill/auto';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';

const DEFAULT_SUPABASE_URL = 'https://hpjizujbzvwkxvfsoqqd.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imhwaml6dWpienZ3a3h2ZnNvcXFkIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzg0Mjc2NzksImV4cCI6MjA5NDAwMzY3OX0.9sbvx4gqUiDc4Kz41KMXylUiQsLTSST2bPhIxfUqdgE';

export const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL || DEFAULT_SUPABASE_URL;
export const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || DEFAULT_SUPABASE_ANON_KEY;

export const isSupabaseConfigured =
  Boolean(supabaseUrl) &&
  Boolean(supabaseAnonKey) &&
  !supabaseUrl.includes('placeholder') &&
  !supabaseAnonKey.includes('placeholder');

const memoryStorage: Record<string, string> = {};

const SafeStorage = {
  getItem: async (key: string): Promise<string | null> => {
    try {
      const val = await AsyncStorage.getItem(key);
      if (val !== null && val !== undefined) return val;
      return memoryStorage[key] || null;
    } catch (e) {
      return memoryStorage[key] || null;
    }
  },
  setItem: async (key: string, value: string): Promise<void> => {
    memoryStorage[key] = value;
    try {
      await AsyncStorage.setItem(key, value);
    } catch (e) {
      // Memory fallback active
    }
  },
  removeItem: async (key: string): Promise<void> => {
    delete memoryStorage[key];
    try {
      await AsyncStorage.removeItem(key);
    } catch (e) {
      // Memory fallback active
    }
  },
};

import { Platform, AppState } from 'react-native';

/**
 * Wraps global `fetch` for all Supabase requests so transient offline/network
 * failures return a clean HTTP 503 Response instead of throwing a raw `TypeError`.
 *
 * Why: `@supabase/auth-js` catches thrown `fetch` errors and passes the raw
 * `TypeError: Network request failed` directly to `console.error(e)`, which
 * triggers a React Native RedBox whenever the device wakes up or goes offline
 * during background token refresh. Returning a 503 causes `@supabase/auth-js`
 * to raise `AuthRetryableFetchError` cleanly without logging a RedBox or wiping
 * the offline session.
 */
const safeSupabaseFetch: typeof fetch = async (input, init) => {
  try {
    return await fetch(input, init);
  } catch (err: any) {
    const msg = String(err?.message || err || '');
    const isNetworkOrAbort =
      err instanceof TypeError ||
      msg.includes('Network request failed') ||
      msg.includes('Failed to fetch') ||
      msg.includes('NetworkError') ||
      msg.includes('network') ||
      err?.name === 'AbortError';

    if (isNetworkOrAbort) {
      return new Response(
        JSON.stringify({
          message: 'Network request failed (offline)',
          details: msg,
          hint: 'Device appears offline or network route is unavailable',
          code: 'NETWORK_OFFLINE',
        }),
        {
          status: 503,
          statusText: 'Service Unavailable',
          headers: { 'Content-Type': 'application/json' },
        }
      );
    }
    throw err;
  }
};

export const supabase = createClient(
  supabaseUrl || 'https://placeholder.supabase.co',
  supabaseAnonKey || 'placeholder-anon-key',
  {
    auth: {
      storage: SafeStorage,
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: Platform.OS === 'web',
      flowType: 'pkce',
    },
    global: {
      fetch: safeSupabaseFetch,
    },
  }
);

// Pause Supabase auth auto-refresh when app is backgrounded/asleep on native
// to avoid queued timer bursts hitting dead network routes upon wake-up.
if (Platform.OS !== 'web') {
  AppState.addEventListener('change', nextState => {
    if (nextState === 'active') {
      supabase.auth.startAutoRefresh();
    } else {
      supabase.auth.stopAutoRefresh();
    }
  });
}

export const GOOGLE_WEB_CLIENT_ID =
  process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID ||
  '597031180305-6ulmsoapmeneas46oam4ss593rfuep4l.apps.googleusercontent.com';



