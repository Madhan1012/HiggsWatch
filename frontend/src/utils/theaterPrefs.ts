import {
  apiClient,
  type BackendPreferences,
  type JellyfinMediaStream,
} from '../services/api';

export type TheaterVideoQuality = 'original' | '1080p' | '720p' | '480p';

export interface TheaterPlaybackPrefs {
  autoplayNext: boolean;
  audioLang: string; // normalized code e.g. 'jpn', 'eng'
  subtitleLang: string; // normalized code e.g. 'eng', 'off'
  quality: TheaterVideoQuality;
}

const STORAGE_KEY = 'higgswatch:theater-playback-prefs';

export const DEFAULT_THEATER_PREFS: TheaterPlaybackPrefs = {
  autoplayNext: true,
  audioLang: 'jpn',
  subtitleLang: 'eng',
  quality: 'original',
};

export function normalizeLangCode(raw?: string | null): string {
  const s = (raw ?? '').trim().toLowerCase();
  if (!s) return '';
  if (s === 'off' || s === 'none') return 'off';
  if (/^(jpn|ja|jap|japanese)$/.test(s) || /\b(japanese|jpn|jap)\b/.test(s)) {
    return 'jpn';
  }
  if (/^(eng|en|english)$/.test(s) || /\b(english|eng)\b/.test(s)) {
    return 'eng';
  }
  return s;
}

export function trackLangCode(t: JellyfinMediaStream): string {
  return normalizeLangCode(t.language) || normalizeLangCode(t.displayTitle);
}

function isValidQuality(q: unknown): q is TheaterVideoQuality {
  return q === 'original' || q === '1080p' || q === '720p' || q === '480p';
}

export function loadLocalTheaterPrefs(): TheaterPlaybackPrefs {
  if (typeof window === 'undefined') return { ...DEFAULT_THEATER_PREFS };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<TheaterPlaybackPrefs>;
      return {
        autoplayNext:
          typeof parsed.autoplayNext === 'boolean'
            ? parsed.autoplayNext
            : DEFAULT_THEATER_PREFS.autoplayNext,
        audioLang: normalizeLangCode(parsed.audioLang) || DEFAULT_THEATER_PREFS.audioLang,
        subtitleLang:
          normalizeLangCode(parsed.subtitleLang) || DEFAULT_THEATER_PREFS.subtitleLang,
        quality: isValidQuality(parsed.quality)
          ? parsed.quality
          : DEFAULT_THEATER_PREFS.quality,
      };
    }
    // Migrate legacy autoplay key if present.
    const legacyAutoplay = window.localStorage.getItem('higgswatch:jellyfin-autoplay-next');
    if (legacyAutoplay !== null) {
      return {
        ...DEFAULT_THEATER_PREFS,
        autoplayNext: legacyAutoplay !== 'false',
      };
    }
  } catch {
    // ignore storage errors
  }
  return { ...DEFAULT_THEATER_PREFS };
}

export function saveLocalTheaterPrefs(prefs: TheaterPlaybackPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    window.localStorage.setItem(
      'higgswatch:jellyfin-autoplay-next',
      String(prefs.autoplayNext)
    );
  } catch {
    // ignore storage errors
  }
}

/**
 * Hydrate playback preferences from the HiggsWatch backend DB so settings persist
 * across devices, browsers, origins, and mid-playback exits.
 */
export async function fetchServerTheaterPrefs(): Promise<TheaterPlaybackPrefs> {
  const local = loadLocalTheaterPrefs();
  try {
    const p = await apiClient.getPreferences();
    const merged: TheaterPlaybackPrefs = {
      autoplayNext:
        typeof p.playbackAutoplayNext === 'boolean'
          ? p.playbackAutoplayNext
          : local.autoplayNext,
      audioLang:
        normalizeLangCode(p.playbackAudioLang) || local.audioLang,
      subtitleLang:
        normalizeLangCode(p.playbackSubtitleLang) || local.subtitleLang,
      quality: isValidQuality(p.playbackQuality) ? p.playbackQuality : local.quality,
    };
    saveLocalTheaterPrefs(merged);
    return merged;
  } catch {
    return local;
  }
}

/**
 * Persist a partial update to both localStorage (immediate) and backend DB (cross-device).
 */
export function persistTheaterPrefsPatch(
  patch: Partial<TheaterPlaybackPrefs>
): TheaterPlaybackPrefs {
  const current = loadLocalTheaterPrefs();
  const next: TheaterPlaybackPrefs = {
    autoplayNext:
      typeof patch.autoplayNext === 'boolean' ? patch.autoplayNext : current.autoplayNext,
    audioLang:
      patch.audioLang !== undefined
        ? normalizeLangCode(patch.audioLang) || DEFAULT_THEATER_PREFS.audioLang
        : current.audioLang,
    subtitleLang:
      patch.subtitleLang !== undefined
        ? normalizeLangCode(patch.subtitleLang) || DEFAULT_THEATER_PREFS.subtitleLang
        : current.subtitleLang,
    quality: isValidQuality(patch.quality) ? patch.quality : current.quality,
  };
  saveLocalTheaterPrefs(next);

  const apiPatch: Partial<BackendPreferences> = {};
  if (patch.autoplayNext !== undefined) apiPatch.playbackAutoplayNext = next.autoplayNext;
  if (patch.audioLang !== undefined) apiPatch.playbackAudioLang = next.audioLang;
  if (patch.subtitleLang !== undefined) apiPatch.playbackSubtitleLang = next.subtitleLang;
  if (patch.quality !== undefined) apiPatch.playbackQuality = next.quality;

  if (Object.keys(apiPatch).length > 0) {
    void apiClient.updatePreferences(apiPatch).catch(() => {
      // localStorage already updated; backend sync best-effort if offline
    });
  }
  return next;
}
