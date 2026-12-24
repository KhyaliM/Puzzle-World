import { Capacitor } from '@capacitor/core';
import {
  AdMob,
  AdmobConsentStatus,
  BannerAdPosition,
  BannerAdSize,
} from '@capacitor-community/admob';
import {
  AdConfig,
  getAdConfig,
  getMissingBannerConfigKeys,
  getMissingRewardedConfigKeys,
} from '../config/ads';
import { RewardedAdVerification } from '../utils/progression';

export interface RewardedAdResult extends RewardedAdVerification {
  errorMessage?: string;
  missingConfigKeys?: string[];
}

export type BannerAdStatus =
  | 'hidden'
  | 'loading'
  | 'loaded'
  | 'offline'
  | 'not_configured'
  | 'unavailable'
  | 'failed';

export interface BannerAdResult {
  status: BannerAdStatus;
  errorMessage?: string;
  missingConfigKeys?: string[];
}

let initializedOnce = false;
let initializationInFlight: Promise<void> | null = null;
let rewardedInFlight = false;

function isNativeAndroid(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

async function ensureInitialized(): Promise<void> {
  if (initializedOnce) return;
  if (initializationInFlight) return initializationInFlight;

  initializationInFlight = (async () => {
    // Obtain UMP consent before initializing/requesting ads.
    let consent = await AdMob.requestConsentInfo();
    if (
      consent.isConsentFormAvailable &&
      consent.status === AdmobConsentStatus.REQUIRED
    ) {
      consent = await AdMob.showConsentForm();
    }
    if (!consent.canRequestAds) {
      throw new Error('Ad consent is not ready. No advertisement was requested.');
    }

    await AdMob.initialize();
    initializedOnce = true;
  })();

  try {
    await initializationInFlight;
  } finally {
    initializationInFlight = null;
  }
}

export function getAdSdkDiagnostics() {
  const config = getAdConfig();
  const pluginAvailable = isNativeAndroid();
  const missingRewarded = getMissingRewardedConfigKeys(config);
  const missingBanner = getMissingBannerConfigKeys(config);
  const online = typeof navigator === 'undefined' ? true : navigator.onLine;

  return {
    platform: config.platform,
    testMode: config.testMode,
    online,
    pluginAvailable,
    missingRewarded,
    missingBanner,
    rewardedReady:
      config.platform === 'capacitor-admob' &&
      online &&
      pluginAvailable &&
      missingRewarded.length === 0,
    bannerReady:
      config.platform === 'capacitor-admob' &&
      online &&
      pluginAvailable &&
      missingBanner.length === 0,
  };
}

/**
 * Show an optional native Rewarded Video.
 * The plugin promise resolves with a reward item only after the SDK grants it.
 * A skipped/closed/failed ad never grants Coins.
 */
export async function loadAndShowRewardedAd(placement: string): Promise<RewardedAdResult> {
  const config = getAdConfig();

  if (rewardedInFlight) {
    return {
      status: 'failed',
      verified: false,
      placement,
      errorMessage: 'An advertisement is already loading. Please wait a moment.',
    };
  }

  if (config.platform !== 'capacitor-admob') {
    return {
      status: 'unavailable',
      verified: false,
      placement,
      errorMessage: 'Rewarded ads are disabled in this build.',
    };
  }

  const missing = getMissingRewardedConfigKeys(config);
  if (missing.length > 0) {
    return {
      status: 'not_configured',
      verified: false,
      placement,
      missingConfigKeys: missing,
      errorMessage: 'Rewarded ads are missing required AdMob configuration.',
    };
  }

  if (!isNativeAndroid()) {
    return {
      status: 'unavailable',
      verified: false,
      placement,
      errorMessage: 'Rewarded video ads are available in the installed Android app only.',
    };
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      status: 'unavailable',
      verified: false,
      placement,
      errorMessage: 'You are offline. Connect to the internet and try again.',
    };
  }

  rewardedInFlight = true;
  try {
    await ensureInitialized();
    await AdMob.prepareRewardVideoAd({
      adId: config.rewardedAdUnitId,
      isTesting: config.testMode,
    });

    // Resolves with the reward only after the SDK records a completed reward.
    const reward = await AdMob.showRewardVideoAd();
    if (!reward || typeof reward.amount !== 'number' || reward.amount <= 0) {
      return {
        status: 'failed',
        verified: false,
        placement,
        adUnitId: config.rewardedAdUnitId,
        errorMessage: 'The ad did not return a verified reward. No Coins were added.',
      };
    }

    return {
      status: 'completed',
      verified: true,
      transactionId: 'admob-reward-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10),
      adUnitId: config.rewardedAdUnitId,
      placement,
    };
  } catch (err: unknown) {
    const code =
      err && typeof err === 'object' && 'code' in err
        ? String((err as { code?: unknown }).code ?? '')
        : '';
    const message =
      err && typeof err === 'object' && 'message' in err
        ? String((err as { message?: unknown }).message ?? 'Rewarded ad failed.')
        : err instanceof Error
          ? err.message
          : 'Rewarded ad failed. Please try again later.';

    return {
      status: code === 'REWARDED_AD_CANCELLED' ? 'cancelled' : 'failed',
      verified: false,
      placement,
      adUnitId: config.rewardedAdUnitId,
      errorMessage:
        code === 'REWARDED_AD_CANCELLED'
          ? 'The video was closed before the reward was earned. No Coins were added.'
          : message,
    };
  } finally {
    rewardedInFlight = false;
  }
}

/** Show a real native adaptive banner on Android. */
export async function showBottomBannerAd(): Promise<BannerAdResult> {
  const config: AdConfig = getAdConfig();

  if (config.platform !== 'capacitor-admob') return { status: 'hidden' };

  const missing = getMissingBannerConfigKeys(config);
  if (missing.length > 0) {
    return { status: 'not_configured', missingConfigKeys: missing };
  }

  if (!isNativeAndroid()) return { status: 'unavailable' };
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { status: 'offline' };
  }

  try {
    await ensureInitialized();
    await AdMob.showBanner({
      adId: config.bannerAdUnitId,
      adSize: BannerAdSize.ADAPTIVE_BANNER,
      position: BannerAdPosition.BOTTOM_CENTER,
      margin: 0,
      isTesting: config.testMode,
    });
    return { status: 'loaded' };
  } catch (err: unknown) {
    const errorMessage =
      err instanceof Error ? err.message : 'Banner ad could not be loaded.';
    return { status: 'failed', errorMessage };
  }
}

export async function hideBottomBannerAd(): Promise<void> {
  if (!isNativeAndroid()) return;
  try {
    await AdMob.hideBanner();
  } catch {
    // Hiding an already hidden banner is harmless.
  }
}
