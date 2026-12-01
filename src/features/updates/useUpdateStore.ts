import { create } from 'zustand';
import {
  checkForAppUpdates,
  AppUpdateInfo,
  openGooglePlayStore,
  openAppleAppStore,
  openDirectApkDownload,
  promptPlatformUpdate,
  subscribeToPlayUpdateDownloaded,
  CURRENT_APP_VERSION,
  CURRENT_BUILD_NUMBER,
} from '../../services/appUpdateService';
import { AppStorage } from '../../lib/storage';

interface UpdateState {
  isChecking: boolean;
  isUpdateAvailable: boolean;
  updateInfo: AppUpdateInfo | null;
  lastCheckedTimestamp: number | null;

  // Actions
  checkUpdates: (force?: boolean, autoPrompt?: boolean) => Promise<AppUpdateInfo | null>;
  promptUpdate: (force?: boolean) => Promise<void>;
  dismissUpdate: () => void;
  openPlayStore: () => Promise<void>;
  openAppStore: () => Promise<void>;
  openDirectApk: () => Promise<void>;
  initUpdateListener: () => () => void;
}

const STORAGE_KEY_LAST_DISMISSED_VERSION = '@splityourtrip_update_dismissed_version';
const CHECK_COOLDOWN_MS = 1000 * 60 * 60 * 12; // 12 hours cooldown for auto-prompt unless forced

export const useUpdateStore = create<UpdateState>((set, get) => ({
  isChecking: false,
  isUpdateAvailable: false,
  updateInfo: null,
  lastCheckedTimestamp: null,

  initUpdateListener: () => {
    return subscribeToPlayUpdateDownloaded(() => {
      console.log('[useUpdateStore] Play Store update downloaded successfully');
    });
  },

  checkUpdates: async (force = false, autoPrompt = true) => {
    const { isChecking, lastCheckedTimestamp, updateInfo } = get();
    const now = Date.now();

    // If recently checked and not forced, return cached state
    if (!force && lastCheckedTimestamp && now - lastCheckedTimestamp < CHECK_COOLDOWN_MS && updateInfo) {
      return updateInfo;
    }

    if (isChecking) return updateInfo;

    set({ isChecking: true });
    try {
      const info = await checkForAppUpdates();
      const dismissedVer = await AppStorage.getItem(STORAGE_KEY_LAST_DISMISSED_VERSION);
      const isDismissed = Boolean(dismissedVer && dismissedVer === info.latestVersion && !force);

      set({
        isChecking: false,
        isUpdateAvailable: info.isUpdateAvailable,
        updateInfo: info,
        lastCheckedTimestamp: now,
      });

      if (info.isUpdateAvailable && autoPrompt && !isDismissed) {
        // Automatically prompt via platform-specific native interface:
        // Android -> Google Play Native In-App Update (Core API bottom sheet)
        // iOS     -> Native System Alert Dialog (Apple 2-button system alert)
        promptPlatformUpdate(info, () => {
          get().dismissUpdate();
        }).catch(() => {});
      }

      return info;
    } catch (err) {
      console.log('[useUpdateStore] Error checking updates:', err);
      set({ isChecking: false });
      return null;
    }
  },

  promptUpdate: async (force = false) => {
    const { updateInfo, checkUpdates } = get();
    let info = updateInfo;
    if (!info || force) {
      info = await checkUpdates(force, false);
    }
    if (info?.isUpdateAvailable) {
      await promptPlatformUpdate(info, () => {
        get().dismissUpdate();
      });
    }
  },

  dismissUpdate: () => {
    const { updateInfo } = get();
    if (updateInfo?.latestVersion) {
      AppStorage.setItem(STORAGE_KEY_LAST_DISMISSED_VERSION, updateInfo.latestVersion).catch(() => {});
    }
  },

  openPlayStore: async () => {
    await openGooglePlayStore();
  },

  openAppStore: async () => {
    await openAppleAppStore();
  },

  openDirectApk: async () => {
    const { updateInfo } = get();
    await openDirectApkDownload(updateInfo?.directApkUrl);
  },
}));
