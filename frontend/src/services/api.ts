import type {
  CategorySection,
  HiggsWatchState,
  IconKey,
  MainCategory,
  MediaEntry,
  MediaPart,
  JellyfinConfigLike,
  PartChapter,
  PartEpisode,
  PartSuwayomiLink,
  QuickStatusSlot,
  SwatchKey,
  ThemePreference,
} from '../types/media';

export interface BackendPreferences {
  theme: ThemePreference;
  defaultHomeQuickSlot: QuickStatusSlot;
  defaultCategoryFilterRailOpen: boolean;
  sidebarCollapsed: boolean;
  lastExportedAt?: string;
  homeLayoutJson?: string;
  musicEnabled?: boolean;
  musicJellyfinEnabled?: boolean;
  musicLocalEnabled?: boolean;
  musicLocalDir?: string;
  musicDefaultBitrate?: number;
  mangaCacheDir?: string;
  mangaCacheMaxGb?: number;
  playbackAutoplayNext?: boolean;
  playbackAudioLang?: string;
  playbackSubtitleLang?: string;
  playbackQuality?: 'original' | '1080p' | '720p' | '480p';
}

export interface BootstrapResponse extends HiggsWatchState {
  preferences: BackendPreferences;
}

export interface ExportPayload extends HiggsWatchState {
  exportedAt: string;
  preferences?: BackendPreferences;
}

export interface LookupCandidate {
  provider: 'anilist' | 'mangadex' | 'tmdb' | 'fanart';
  id: string;
  category: MainCategory;
  title: string;
  altTitles?: string[];
  synopsis?: string;
  year?: number;
  format?: string;
  countryOfOrigin?: string;
  subcategory: string;
  coverUrl?: string;
  coverSource?: string;
  bannerUrl?: string;
  bannerSource?: string;
  hasBannerImage?: boolean;
  episodes?: number | null;
  chapters?: number | null;
  labels?: string[];
  status?: string;
  subtitle?: string;
}

export interface LookupDetailPart {
  label: string;
  current: number;
  total: number | null;
  order: number;
}

export interface LookupDetail {
  provider: 'anilist' | 'mangadex' | 'tmdb' | 'fanart';
  id: string;
  category: MainCategory;
  title: string;
  altTitles?: string[];
  synopsis?: string;
  year?: number;
  format?: string;
  countryOfOrigin?: string;
  subcategory: string;
  coverUrl?: string;
  coverSource?: string;
  bannerUrl?: string;
  bannerSource?: string;
  hasBannerImage?: boolean;
  labels: string[];
  parts: LookupDetailPart[];
  latestChapter?: number | null;
  mangaupdatesId?: number | null;
  chapterCountSource?: string;
  artworkFlags?: string[];
  relatedExternalIds?: string[];
  seasonExternalIds?: string[];
}

export interface ScannerFieldConfig {
  updateAll?: boolean;
  cover: boolean;
  banner: boolean;
  parts: boolean;
  subcategory: boolean;
  labels: boolean;
  related: boolean;
}

export interface ScannerScopeConfig {
  type: 'missing_only' | 'filter' | 'custom' | 'all';
  category?: string;
  sectionId?: string;
  subcategoryId?: string;
  mediaIds?: string[];
}

export interface ScannerRunRequest {
  mode?: string;
  fields?: ScannerFieldConfig;
  scope?: ScannerScopeConfig;
  batchSize?: number;
  forceOverwriteManual?: boolean;
}

export interface ScannerConfig {
  enabled: boolean;
  interval: 'off' | 'daily' | 'weekly';
  coverSourcePriority: Record<string, string>;
  mangadexPreferVol1: boolean;
  forceOverwriteManual: boolean;
  smartActiveOnly?: boolean;
  fields?: ScannerFieldConfig;
}

export interface ScannerStatus {
  running: boolean;
  mode?: string;
  startedAt?: string;
  finishedAt?: string;
  nextRunAt?: string;
  processed: number;
  total: number;
  currentTitle?: string;
  reviewCount?: number;
  changeLog?: string[];
  config: ScannerConfig;
  providers: {
    tmdbConfigured: boolean;
    fanartConfigured: boolean;
  };
  providerCooldowns?: Record<string, string>;
  lastSummary: {
    updated: number;
    skippedManual: number;
    queuedForReview?: number;
    missingOfficialCover: number;
    missingOfficialBanner: number;
    errors: number;
  };
  flaggedEntries: Array<{
    id: string;
    title: string;
    category: MainCategory;
    flags: string[];
    coverSource?: string;
    bannerSource?: string;
  }>;
}

export interface ScannerReviewItem {
  mediaId: string;
  title: string;
  category: MainCategory;
  sectionId: string;
  queryUsed: string;
  candidates: LookupCandidate[];
  updatedAt: string;
}

export interface BackupConfig {
  enabled: boolean;
  interval: 'off' | 'daily' | 'weekly';
  keepCount: number;
}

export interface BackupStatus {
  config: BackupConfig;
  lastBackupAt?: string;
  nextBackupAt?: string;
  backupDir: string;
  files: Array<{
    name: string;
    sizeBytes: number;
    createdAt: string;
  }>;
}

export type JellyfinConfig = JellyfinConfigLike;

export interface YouTubeLinkResponse {
  playlistId: string;
  channel: string;
  syncedCount: number;
  episodes: PartEpisode[];
}

export interface YouTubeCatalogChannelCount {
  channelId: string;
  channelName: string;
  channelTier: number;
  count: number;
}

export interface YouTubeCatalogStatus {
  enabled: boolean;
  includeIndiaChannels: boolean;
  lastSyncAt: string;
  running: boolean;
  lastError?: string;
  channels: YouTubeCatalogChannelCount[];
}

export interface YouTubeCandidate {
  id: number;
  mediaId: string;
  mediaTitle?: string;
  partId?: string;
  partLabel?: string;
  playlistId: string;
  channelName: string;
  rawTitle: string;
  firstVideoId?: string;
  videoCount: number;
  score: number;
  reason: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface YouTubePreviewGroup {
  partId: string;
  label: string;
  mappedCount: number;
  total?: number | null;
}

export interface YouTubePreviewResponse {
  mode: 'playlist' | 'video';
  playlistId?: string;
  videoId?: string;
  channel?: string;
  totalResolved: number;
  isMultiSeason: boolean;
  groups: YouTubePreviewGroup[];
  warnings?: string[];
}

export interface YouTubeMediaGroup {
  partId: string;
  label: string;
  syncedCount: number;
  episodes: MediaPart['episodes'];
}

export interface YouTubeMediaLinkResponse {
  playlistId?: string;
  videoId?: string;
  channel?: string;
  syncedCount: number;
  groups: YouTubeMediaGroup[];
}

export interface YouTubeCatalogPreviewMatch {
  playlistId: string;
  channelName: string;
  channelTier: number;
  rawTitle: string;
  seasonHint?: number;
  isMega?: boolean;
  videoCount: number;
  score: number;
}

export interface YouTubeCatalogPreviewResult {
  primaryChannel?: string;
  matchedSeasons: number;
  matches: YouTubeCatalogPreviewMatch[];
}

export interface YouTubeDiscoverResult {
  mediaId: string;
  linkedParts: number;
  linkedEps: number;
  queuedCount: number;
  skipped?: string;
  debugTrace?: string[];
}

export interface JellyfinTestResult {
  ok: boolean;
  serverName: string;
  serverId: string;
  userId?: string;
  librariesCount: number;
  seriesCount?: number;
  moviesCount?: number;
  musicPlaylistsCount?: number;
  musicAlbumsCount?: number;
  musicTracksCount?: number;
  error?: string;
}

export interface SuwayomiConfig {
  enabled: boolean;
  url: string;
}

export interface SuwayomiTestResult {
  ok: boolean;
  serverName?: string;
  version?: string;
  localSourcePath?: string;
  localSeries: number;
  error?: string;
}

export interface SuwayomiLibraryItem {
  mangaId: number;
  title: string;
  url: string;
  coverProxyUrl: string;
  status: 'linked' | 'suggested' | 'unmatched';
  linked?: {
    partId: string;
    mediaId: string;
    mediaTitle: string;
    partLabel: string;
  };
  suggested?: {
    mediaId: string;
    partId: string;
    mediaTitle: string;
    partLabel: string;
    score: number;
  };
}

export interface PartChaptersResponse {
  partId: string;
  suwayomiLink?: PartSuwayomiLink | null;
  chapters: PartChapter[];
}

export interface SuwayomiChapterPagesResponse {
  chapterId: number;
  mangaId: number;
  pageCount: number;
}

export interface SuwayomiUpdateCandidate {
  mediaId: string;
  partId: string;
  mediaTitle: string;
  partLabel: string;
  score: number;
  existingMangaId?: number;
  existingMangaUrl?: string;
}

export interface SuwayomiAutoLinkedItem {
  mangaId: number;
  title: string;
  mediaId: string;
  mediaTitle: string;
  partId: string;
  partLabel: string;
  chapters: number;
}

export interface SuwayomiPendingApproval {
  mangaId: number;
  title: string;
  url: string;
  coverProxyUrl: string;
  kind: 'fuzzy_match' | 'multiple_matches' | 'replace_link' | 'create_entry';
  before: string;
  after: string;
  candidates?: SuwayomiUpdateCandidate[];
}

export interface SuwayomiUpdateLocalResponse {
  autoLinked: SuwayomiAutoLinkedItem[];
  synced: SuwayomiAutoLinkedItem[];
  pendingApprovals: SuwayomiPendingApproval[];
  errors: string[];
}

export interface JellyfinMediaStream {
  index: number;
  type: string;
  language?: string;
  displayTitle?: string;
  codec?: string;
  channels?: number;
  isDefault?: boolean;
  isExternal?: boolean;
}

export interface JellyfinPlaybackInfo {
  itemId: string;
  mediaSourceId: string;
  durationSec?: number;
  container?: string;
  videoWidth?: number;
  videoHeight?: number;
  videoCodec?: string;
  videoBitrate?: number;
  audioTracks: JellyfinMediaStream[];
  subtitleTracks: JellyfinMediaStream[];
}

export type MusicSourceKind = 'jellyfin' | 'local' | 'offline';

export interface MusicPlaylist {
  id: string;
  source: MusicSourceKind;
  name: string;
  trackCount: number;
  durationSec?: number;
  artworkUrl?: string;
  overview?: string;
}

export interface MusicAlbum {
  id: string;
  source: MusicSourceKind;
  name: string;
  artist?: string;
  year?: number;
  trackCount: number;
  durationSec?: number;
  artworkUrl?: string;
}

export interface MusicArtist {
  id: string;
  source: MusicSourceKind;
  name: string;
  albumCount?: number;
  trackCount?: number;
  artworkUrl?: string;
}

export interface MusicTrack {
  id: string;
  source: MusicSourceKind;
  playlistId?: string;
  title: string;
  artist?: string;
  album?: string;
  albumId?: string;
  trackNumber?: number;
  durationSec?: number;
  streamUrl: string;
  artworkUrl?: string;
}

export interface UpstreamServiceStatus {
  configured: boolean;
  reachable: boolean;
  checkedAt?: string;
  error?: string;
}

export interface UpstreamStatusResponse {
  jellyfin: UpstreamServiceStatus;
  suwayomi: UpstreamServiceStatus;
}

export interface MangaCacheConfig {
  dir: string;
  defaultDir: string;
  maxGb: number;
}

export interface CachedChapterRecord {
  partId: string;
  chapterId: number;
  chapterNum: number;
  pageCount: number;
  sizeBytes: number;
  cachedAt: string;
}

export interface MangaCacheJobStatus {
  active: boolean;
  scope?: string;
  from?: number;
  to?: number;
  completedChapters: number;
  skippedChapters: number;
  totalChapters: number;
  currentChapterNum?: number;
  currentChapterId?: number;
  currentPage: number;
  currentChapterPages: number;
  error?: string;
  cancelled?: boolean;
  updatedAt?: string;
}

export interface PartMangaCacheStatus {
  partId: string;
  cachedChapterIds: number[];
  cachedChapters: CachedChapterRecord[];
  cachedCount: number;
  totalChapters: number;
  totalBytes: number;
  job?: MangaCacheJobStatus | null;
}

export interface CachedSeriesSummary {
  partId: string;
  mediaId: string;
  mediaTitle: string;
  partLabel: string;
  mangaId: number;
  cachedCount: number;
  totalCount: number;
  sizeBytes: number;
  minChapter?: number;
  maxChapter?: number;
  cachedAt?: string;
}

export interface SuwayomiCacheSummaryResponse {
  config: MangaCacheConfig;
  totalBytes: number;
  series: CachedSeriesSummary[];
}

export interface JellyfinCandidate {
  id: string;
  name: string;
  year?: number;
  type: string;
  tmdbId?: string;
  anilistId?: string;
}

export interface JellyfinSyncResult {
  matchedEntries: number;
  matchedEpisodes: number;
  unmatchedLocalItems: number;
  unmatchedItems?: JellyfinCandidate[];
  lastSyncAt?: string;
}

async function requestJson<T>(
  input: string,
  init?: RequestInit,
  opts?: { timeoutMs?: number }
): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let controller: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let signal = init?.signal;

  if (opts?.timeoutMs && opts.timeoutMs > 0 && !signal) {
    controller = new AbortController();
    signal = controller.signal;
    timer = setTimeout(() => controller?.abort(), opts.timeoutMs);
  }

  try {
    const res = await fetch(input, { ...init, headers, signal });
    if (!res.ok) {
      let message = `Request failed (${res.status})`;
      try {
        const data = (await res.json()) as { error?: string };
        if (data?.error) message = data.error;
      } catch {
        // ignore parse failure
      }
      throw new Error(message);
    }
    if (res.status === 204) {
      return undefined as T;
    }
    return (await res.json()) as T;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export const apiClient = {
  bootstrap(opts?: { timeoutMs?: number }): Promise<BootstrapResponse> {
    return requestJson<BootstrapResponse>('/api/v1/bootstrap', undefined, opts);
  },

  getMedia(id: string): Promise<MediaEntry> {
    return requestJson<MediaEntry>(`/api/v1/media/${encodeURIComponent(id)}`);
  },

  createMedia(input: {
    id?: string;
    title: string;
    category: MainCategory;
    subcategory: string;
    sectionId: string;
    isHome: boolean;
    isBanner: boolean;
    isRewatch: boolean;
    labels: string[];
    rating: string;
    coverUrl?: string;
    bannerUrl?: string;
    coverSource?: string;
    bannerSource?: string;
    fallbackCoverUrl?: string;
    streamUrl?: string;
    jellyfinItemId?: string;
    youtubeVideoId?: string;
    anilistId?: number | null;
    mangadexId?: string;
    latestChapter?: number | null;
    mangaupdatesId?: number | null;
    chapterCountSource?: string;
    altTitles?: string[];
    synopsis?: string;
    releaseYear?: number | null;
    notes?: string;
    parts?: MediaPart[];
  }): Promise<MediaEntry> {
    return requestJson<MediaEntry>('/api/v1/media', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  updateMedia(
    id: string,
    patch: Partial<{
      title: string;
      category: MainCategory;
      subcategory: string;
      sectionId: string;
      isHome: boolean;
      isBanner: boolean;
      isRewatch: boolean;
      labels: string[];
      rating: string;
      coverUrl: string;
      bannerUrl: string;
      coverSource: string;
      bannerSource: string;
      clearAniListId: boolean;
      clearTmdbId: boolean;
      mangadexId: string;
      latestChapter: number | null;
      clearLatestChapter: boolean;
      chapterCountSource: string;
      fallbackCoverUrl: string;
      streamUrl: string;
      jellyfinItemId: string;
      youtubeVideoId: string;
      altTitles: string[];
      synopsis: string;
      releaseYear: number | null;
      clearReleaseYear: boolean;
      notes: string;
    }>
  ): Promise<MediaEntry> {
    return requestJson<MediaEntry>(`/api/v1/media/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  deleteMedia(id: string): Promise<{ deletedId: string; undoToken: string }> {
    return requestJson<{ deletedId: string; undoToken: string }>(
      `/api/v1/media/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    );
  },

  reorderMedia(input: {
    category: MainCategory;
    sectionId: string;
    isRewatch: boolean;
    orderedIds: string[];
  }): Promise<void> {
    return requestJson<void>('/api/v1/media/reorder', {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  },

  undoDelete(undoToken: string): Promise<MediaEntry> {
    return requestJson<MediaEntry>('/api/v1/media/undo-delete', {
      method: 'POST',
      body: JSON.stringify({ undoToken }),
    });
  },

  addPart(
    mediaId: string,
    input: {
      id?: string;
      label: string;
      current?: number;
      total: number | null;
      streamUrl?: string;
      order?: number;
      youtubePlaylistId?: string;
      youtubeChannel?: string;
      jellyfinSeasonId?: string;
      episodes?: PartEpisode[];
    }
  ): Promise<MediaPart> {
    return requestJson<MediaPart>(
      `/api/v1/media/${encodeURIComponent(mediaId)}/parts`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      }
    );
  },

  updatePart(
    partId: string,
    patch: {
      label?: string;
      current?: number;
      delta?: number;
      total?: number | null;
      clearTotal?: boolean;
      streamUrl?: string;
      order?: number;
      youtubePlaylistId?: string;
      youtubeChannel?: string;
      jellyfinSeasonId?: string;
      episodes?: PartEpisode[];
    }
  ): Promise<MediaPart> {
    return requestJson<MediaPart>(
      `/api/v1/parts/${encodeURIComponent(partId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    );
  },

  deletePart(partId: string): Promise<void> {
    return requestJson<void>(`/api/v1/parts/${encodeURIComponent(partId)}`, {
      method: 'DELETE',
    });
  },

  linkRelation(
    entryIdA: string,
    entryIdB: string,
    bidirectional = true
  ): Promise<void> {
    return requestJson<void>(
      `/api/v1/media/${encodeURIComponent(entryIdA)}/relations/${encodeURIComponent(entryIdB)}?bidirectional=${bidirectional}`,
      { method: 'POST' }
    );
  },

  unlinkRelation(
    entryIdA: string,
    entryIdB: string,
    bidirectional = true
  ): Promise<void> {
    return requestJson<void>(
      `/api/v1/media/${encodeURIComponent(entryIdA)}/relations/${encodeURIComponent(entryIdB)}?bidirectional=${bidirectional}`,
      { method: 'DELETE' }
    );
  },

  createSection(input: {
    id?: string;
    category: MainCategory;
    name: string;
    icon: IconKey;
    color: SwatchKey;
    isRewatchColumn: boolean;
  }): Promise<CategorySection> {
    return requestJson<CategorySection>('/api/v1/sections', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  updateSection(
    sectionId: string,
    patch: {
      name?: string;
      icon?: IconKey;
      color?: SwatchKey;
      isRewatchColumn?: boolean;
    }
  ): Promise<CategorySection> {
    return requestJson<CategorySection>(
      `/api/v1/sections/${encodeURIComponent(sectionId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    );
  },

  reorderSections(
    category: MainCategory,
    orderedIds: string[]
  ): Promise<{ sections: CategorySection[] }> {
    return requestJson<{ sections: CategorySection[] }>(
      '/api/v1/sections/reorder',
      {
        method: 'PUT',
        body: JSON.stringify({ category, orderedIds }),
      }
    );
  },

  deleteSection(sectionId: string, reassignToId: string): Promise<void> {
    return requestJson<void>(
      `/api/v1/sections/${encodeURIComponent(sectionId)}?reassignToId=${encodeURIComponent(reassignToId)}`,
      { method: 'DELETE' }
    );
  },

  createSubcategory(category: MainCategory, name: string): Promise<{ id: string; category: MainCategory; name: string; order: number }> {
    return requestJson('/api/v1/subcategories', {
      method: 'POST',
      body: JSON.stringify({ category, name }),
    });
  },

  updateSubcategory(
    category: MainCategory,
    oldName: string,
    newName: string
  ): Promise<{ id: string; category: MainCategory; name: string; order: number }> {
    return requestJson(
      `/api/v1/subcategories/${encodeURIComponent(oldName)}?category=${encodeURIComponent(category)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ category, name: newName }),
      }
    );
  },

  deleteSubcategory(
    category: MainCategory,
    name: string,
    reassignTo: string
  ): Promise<void> {
    return requestJson<void>(
      `/api/v1/subcategories/${encodeURIComponent(name)}?category=${encodeURIComponent(category)}&reassignTo=${encodeURIComponent(reassignTo)}`,
      { method: 'DELETE' }
    );
  },

  getPreferences(): Promise<BackendPreferences> {
    return requestJson<BackendPreferences>('/api/v1/preferences');
  },

  updatePreferences(
    patch: Partial<BackendPreferences>
  ): Promise<BackendPreferences> {
    return requestJson<BackendPreferences>('/api/v1/preferences', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  exportBackup(): Promise<ExportPayload> {
    return requestJson<ExportPayload>('/api/v1/export');
  },

  importBackup(payload: HiggsWatchState): Promise<BootstrapResponse> {
    return requestJson<BootstrapResponse>('/api/v1/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  reset(): Promise<BootstrapResponse> {
    return requestJson<BootstrapResponse>('/api/v1/reset', {
      method: 'POST',
    });
  },

  lookup(
    category: MainCategory,
    q: string,
    opts?: { fuzzy?: boolean }
  ): Promise<{ results: LookupCandidate[] }> {
    const fuzzyParam = opts?.fuzzy ? '&fuzzy=1' : '';
    return requestJson<{ results: LookupCandidate[] }>(
      `/api/v1/lookup?category=${encodeURIComponent(category)}&q=${encodeURIComponent(q)}${fuzzyParam}`
    );
  },

  lookupDetail(
    category: MainCategory,
    provider: string,
    id: string
  ): Promise<LookupDetail> {
    return requestJson<LookupDetail>(
      `/api/v1/lookup/detail?category=${encodeURIComponent(category)}&provider=${encodeURIComponent(provider)}&id=${encodeURIComponent(id)}`
    );
  },

  scannerStatus(): Promise<ScannerStatus> {
    return requestJson<ScannerStatus>('/api/v1/scanner/status');
  },

  scannerRun(
    mode: 'missing_only' | 'all',
    forceOverwriteManual = false
  ): Promise<ScannerStatus> {
    return requestJson<ScannerStatus>('/api/v1/scanner/run', {
      method: 'POST',
      body: JSON.stringify({ mode, forceOverwriteManual }),
    });
  },

  scannerRunRequest(req: ScannerRunRequest): Promise<ScannerStatus> {
    return requestJson<ScannerStatus>('/api/v1/scanner/run', {
      method: 'POST',
      body: JSON.stringify(req),
    });
  },

  scannerReviewList(): Promise<{ items: ScannerReviewItem[] }> {
    return requestJson<{ items: ScannerReviewItem[] }>('/api/v1/scanner/review');
  },

  scannerReviewSearch(
    mediaId: string,
    query: string
  ): Promise<{ results: LookupCandidate[] }> {
    return requestJson<{ results: LookupCandidate[] }>(
      `/api/v1/scanner/review/${encodeURIComponent(mediaId)}/search`,
      { method: 'POST', body: JSON.stringify({ query }) }
    );
  },

  scannerReviewResolve(
    mediaId: string,
    input: {
      provider: string;
      externalId: string;
      fixDisplayTitle: boolean;
      fields?: ScannerFieldConfig;
    }
  ): Promise<MediaEntry> {
    return requestJson<MediaEntry>(
      `/api/v1/scanner/review/${encodeURIComponent(mediaId)}/resolve`,
      { method: 'POST', body: JSON.stringify(input) }
    );
  },

  scannerReviewDismiss(mediaId: string): Promise<void> {
    return requestJson<void>(
      `/api/v1/scanner/review/${encodeURIComponent(mediaId)}`,
      { method: 'DELETE' }
    );
  },

  backupsStatus(): Promise<BackupStatus> {
    return requestJson<BackupStatus>('/api/v1/backups');
  },

  backupsRun(): Promise<BackupStatus> {
    return requestJson<BackupStatus>('/api/v1/backups/run', { method: 'POST' });
  },

  backupsUpdateConfig(patch: Partial<BackupConfig>): Promise<BackupConfig> {
    return requestJson<BackupConfig>('/api/v1/backups/config', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  jellyfinConfig(): Promise<JellyfinConfig> {
    return requestJson<JellyfinConfig>('/api/v1/jellyfin/config');
  },

  updateJellyfinConfig(patch: {
    enabled?: boolean;
    internalUrl?: string;
    publicUrl?: string;
    apiKey?: string;
    clearApiKey?: boolean;
  }): Promise<JellyfinConfig> {
    return requestJson<JellyfinConfig>('/api/v1/jellyfin/config', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  testJellyfin(body?: { internalUrl?: string; publicUrl?: string; apiKey?: string }): Promise<JellyfinTestResult> {
    return requestJson<JellyfinTestResult>('/api/v1/jellyfin/test', {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    });
  },

  searchJellyfin(q: string, category?: string): Promise<{ results: JellyfinCandidate[] }> {
    const qs = category ? `&category=${encodeURIComponent(category)}` : '';
    return requestJson<{ results: JellyfinCandidate[] }>(
      `/api/v1/jellyfin/search?q=${encodeURIComponent(q)}${qs}`
    );
  },

  syncJellyfin(): Promise<JellyfinSyncResult> {
    return requestJson<JellyfinSyncResult>('/api/v1/jellyfin/sync', { method: 'POST' });
  },

  linkJellyfin(mediaId: string, jellyfinItemId: string): Promise<{ entry: MediaEntry; matchedEpisodes: number }> {
    return requestJson<{ entry: MediaEntry; matchedEpisodes: number }>(
      `/api/v1/media/${encodeURIComponent(mediaId)}/jellyfin`,
      { method: 'POST', body: JSON.stringify({ jellyfinItemId }) }
    );
  },

  unlinkJellyfin(mediaId: string): Promise<MediaEntry> {
    return requestJson<MediaEntry>(`/api/v1/media/${encodeURIComponent(mediaId)}/jellyfin`, {
      method: 'DELETE',
    });
  },

  jellyfinVideoInfo(itemId: string): Promise<JellyfinPlaybackInfo> {
    return requestJson<JellyfinPlaybackInfo>(
      `/api/v1/jellyfin/video/${encodeURIComponent(itemId)}/info`
    );
  },

  suwayomiConfig(): Promise<SuwayomiConfig> {
    return requestJson<SuwayomiConfig>('/api/v1/suwayomi/config');
  },

  updateSuwayomiConfig(patch: {
    enabled?: boolean;
    url?: string;
  }): Promise<SuwayomiConfig> {
    return requestJson<SuwayomiConfig>('/api/v1/suwayomi/config', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  testSuwayomi(body?: { url?: string }): Promise<SuwayomiTestResult> {
    return requestJson<SuwayomiTestResult>('/api/v1/suwayomi/test', {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    });
  },

  suwayomiLibrary(): Promise<{ items: SuwayomiLibraryItem[] }> {
    return requestJson<{ items: SuwayomiLibraryItem[] }>('/api/v1/suwayomi/library');
  },

  suwayomiUpdateLocal(): Promise<SuwayomiUpdateLocalResponse> {
    return requestJson<SuwayomiUpdateLocalResponse>('/api/v1/suwayomi/update-local', {
      method: 'POST',
    });
  },

  linkPartSuwayomi(
    partId: string,
    input: { mangaId: number; mangaUrl?: string }
  ): Promise<{ entry: MediaEntry; chapters: PartChapter[] }> {
    return requestJson<{ entry: MediaEntry; chapters: PartChapter[] }>(
      `/api/v1/parts/${encodeURIComponent(partId)}/suwayomi`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      }
    );
  },

  unlinkPartSuwayomi(partId: string): Promise<MediaEntry> {
    return requestJson<MediaEntry>(
      `/api/v1/parts/${encodeURIComponent(partId)}/suwayomi`,
      { method: 'DELETE' }
    );
  },

  syncPartSuwayomi(partId: string): Promise<{
    partId: string;
    mangaId: number;
    mangaUrl: string;
    chapters: PartChapter[];
  }> {
    return requestJson(
      `/api/v1/parts/${encodeURIComponent(partId)}/suwayomi/sync`,
      { method: 'POST' }
    );
  },

  partChapters(partId: string): Promise<PartChaptersResponse> {
    return requestJson<PartChaptersResponse>(
      `/api/v1/parts/${encodeURIComponent(partId)}/chapters`
    );
  },

  suwayomiChapterPages(chapterId: number): Promise<SuwayomiChapterPagesResponse> {
    return requestJson<SuwayomiChapterPagesResponse>(
      `/api/v1/suwayomi/chapters/${chapterId}/pages`
    );
  },

  musicPlaylists(source?: string): Promise<{ playlists: MusicPlaylist[]; warnings?: string[]; pcOffline?: boolean }> {
    const qs = source && source !== 'all' ? `?source=${encodeURIComponent(source)}` : '';
    return requestJson<{ playlists: MusicPlaylist[]; warnings?: string[]; pcOffline?: boolean }>(
      `/api/v1/music/playlists${qs}`
    );
  },

  upstreamStatus(refresh = false): Promise<UpstreamStatusResponse> {
    const qs = refresh ? '?refresh=1' : '';
    return requestJson<UpstreamStatusResponse>(`/api/v1/upstream/status${qs}`);
  },

  partSuwayomiCacheStart(
    partId: string,
    body: { scope: 'all' | 'range'; from?: number; to?: number }
  ): Promise<{ partId: string; job: MangaCacheJobStatus }> {
    return requestJson<{ partId: string; job: MangaCacheJobStatus }>(
      `/api/v1/parts/${encodeURIComponent(partId)}/suwayomi/cache`,
      { method: 'POST', body: JSON.stringify(body) }
    );
  },

  partSuwayomiCacheStatus(partId: string): Promise<PartMangaCacheStatus> {
    return requestJson<PartMangaCacheStatus>(
      `/api/v1/parts/${encodeURIComponent(partId)}/suwayomi/cache/status`
    );
  },

  partSuwayomiCacheCancel(
    partId: string
  ): Promise<{ partId: string; cancelled: boolean; job?: MangaCacheJobStatus | null }> {
    return requestJson<{ partId: string; cancelled: boolean; job?: MangaCacheJobStatus | null }>(
      `/api/v1/parts/${encodeURIComponent(partId)}/suwayomi/cache/cancel`,
      { method: 'POST' }
    );
  },

  partSuwayomiCacheDelete(
    partId: string,
    range?: { from?: number; to?: number }
  ): Promise<{ partId: string; removed: number }> {
    const params = new URLSearchParams();
    if (range?.from !== undefined) params.set('from', String(range.from));
    if (range?.to !== undefined) params.set('to', String(range.to));
    const qs = params.toString();
    return requestJson<{ partId: string; removed: number }>(
      `/api/v1/parts/${encodeURIComponent(partId)}/suwayomi/cache${qs ? `?${qs}` : ''}`,
      { method: 'DELETE' }
    );
  },

  suwayomiCacheSummary(): Promise<SuwayomiCacheSummaryResponse> {
    return requestJson<SuwayomiCacheSummaryResponse>('/api/v1/suwayomi/cache/summary');
  },

  updateSuwayomiCacheConfig(patch: {
    dir?: string;
    maxGb?: number;
  }): Promise<MangaCacheConfig> {
    return requestJson<MangaCacheConfig>('/api/v1/suwayomi/cache/config', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  musicPlaylistTracks(source: MusicSourceKind, id: string): Promise<{ tracks: MusicTrack[] }> {
    return requestJson<{ tracks: MusicTrack[] }>(
      `/api/v1/music/playlists/${encodeURIComponent(source)}/${encodeURIComponent(id)}`
    );
  },

  musicAlbums(q?: string, source?: string): Promise<{ albums: MusicAlbum[] }> {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (source && source !== 'all') params.set('source', source);
    const qs = params.toString();
    return requestJson<{ albums: MusicAlbum[] }>(`/api/v1/music/albums${qs ? `?${qs}` : ''}`);
  },

  musicAlbumTracks(source: MusicSourceKind, id: string): Promise<{ tracks: MusicTrack[] }> {
    return requestJson<{ tracks: MusicTrack[] }>(
      `/api/v1/music/albums/${encodeURIComponent(source)}/${encodeURIComponent(id)}`
    );
  },

  musicArtists(q?: string, source?: string): Promise<{ artists: MusicArtist[] }> {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (source && source !== 'all') params.set('source', source);
    const qs = params.toString();
    return requestJson<{ artists: MusicArtist[] }>(`/api/v1/music/artists${qs ? `?${qs}` : ''}`);
  },

  musicArtistTracks(source: MusicSourceKind, id: string): Promise<{ tracks: MusicTrack[] }> {
    return requestJson<{ tracks: MusicTrack[] }>(
      `/api/v1/music/artists/${encodeURIComponent(source)}/${encodeURIComponent(id)}`
    );
  },

  musicTracks(
    q?: string,
    source?: string,
    opts?: { limit?: number; offset?: number }
  ): Promise<{ tracks: MusicTrack[]; total?: number }> {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (source && source !== 'all') params.set('source', source);
    if (opts?.limit !== undefined) params.set('limit', String(opts.limit));
    if (opts?.offset !== undefined) params.set('offset', String(opts.offset));
    const qs = params.toString();
    return requestJson<{ tracks: MusicTrack[]; total?: number }>(
      `/api/v1/music/tracks${qs ? `?${qs}` : ''}`
    );
  },

  linkYouTube(
    partId: string,
    url: string,
    opts?: { pinToSeason?: boolean; lockSource?: boolean }
  ): Promise<YouTubeLinkResponse> {
    return requestJson<YouTubeLinkResponse>(`/api/v1/parts/${encodeURIComponent(partId)}/youtube`, {
      method: 'POST',
      body: JSON.stringify({ url, ...opts }),
    });
  },

  previewYouTubeForMedia(
    mediaId: string,
    input: { url: string; partId?: string; pinToSeason?: boolean }
  ): Promise<YouTubePreviewResponse> {
    return requestJson<YouTubePreviewResponse>(
      `/api/v1/media/${encodeURIComponent(mediaId)}/youtube/preview`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      }
    );
  },

  linkYouTubeForMedia(
    mediaId: string,
    input: { url: string; partId?: string; pinToSeason?: boolean; lockSource?: boolean }
  ): Promise<YouTubeMediaLinkResponse> {
    return requestJson<YouTubeMediaLinkResponse>(
      `/api/v1/media/${encodeURIComponent(mediaId)}/youtube`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      }
    );
  },

  syncYouTube(partId: string): Promise<YouTubeLinkResponse> {
    return requestJson<YouTubeLinkResponse>(`/api/v1/parts/${encodeURIComponent(partId)}/youtube/sync`, {
      method: 'POST',
    });
  },

  unlinkYouTube(partId: string): Promise<YouTubeLinkResponse> {
    return requestJson<YouTubeLinkResponse>(`/api/v1/parts/${encodeURIComponent(partId)}/youtube`, {
      method: 'DELETE',
    });
  },

  youtubeCatalogStatus(): Promise<YouTubeCatalogStatus> {
    return requestJson<YouTubeCatalogStatus>('/api/v1/youtube/catalog/status');
  },

  youtubeCatalogSync(full?: boolean): Promise<YouTubeCatalogStatus> {
    const qs = full ? '?full=1' : '';
    return requestJson<YouTubeCatalogStatus>(`/api/v1/youtube/catalog/sync${qs}`, {
      method: 'POST',
    });
  },

  previewYouTubeCatalog(input: {
    title: string;
    altTitles?: string[];
    partsCount?: number;
  }): Promise<YouTubeCatalogPreviewResult> {
    return requestJson<YouTubeCatalogPreviewResult>('/api/v1/youtube/catalog/preview', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  updateYouTubeConfig(patch: {
    enabled?: boolean;
    includeIndiaChannels?: boolean;
  }): Promise<YouTubeCatalogStatus> {
    return requestJson<YouTubeCatalogStatus>('/api/v1/youtube/config', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  youtubeCandidates(mediaId?: string): Promise<{ candidates: YouTubeCandidate[] }> {
    const qs = mediaId ? `?mediaId=${encodeURIComponent(mediaId)}` : '';
    return requestJson<{ candidates: YouTubeCandidate[] }>(`/api/v1/youtube/candidates${qs}`);
  },

  approveYouTubeCandidate(id: number): Promise<{ approved: boolean; playlistId: string; channel: string; syncedCount: number }> {
    return requestJson(`/api/v1/youtube/candidates/${id}/approve`, {
      method: 'POST',
    });
  },

  dismissYouTubeCandidate(id: number): Promise<{ dismissed: boolean }> {
    return requestJson(`/api/v1/youtube/candidates/${id}`, {
      method: 'DELETE',
    });
  },

  discoverYouTube(mediaId: string): Promise<YouTubeDiscoverResult> {
    return requestJson<YouTubeDiscoverResult>(
      `/api/v1/media/${encodeURIComponent(mediaId)}/youtube/discover`,
      { method: 'POST' }
    );
  },

  scannerStop(): Promise<ScannerStatus> {
    return requestJson<ScannerStatus>('/api/v1/scanner/stop', {
      method: 'POST',
    });
  },

  scannerUpdateConfig(
    patch: Partial<ScannerConfig>
  ): Promise<ScannerConfig> {
    return requestJson<ScannerConfig>('/api/v1/scanner/config', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },
};
