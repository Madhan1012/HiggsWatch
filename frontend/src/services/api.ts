import type {
  CategorySection,
  HiggsWatchState,
  IconKey,
  MainCategory,
  MediaEntry,
  MediaPart,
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
}

export interface BootstrapResponse extends HiggsWatchState {
  preferences: BackendPreferences;
}

export interface ExportPayload extends HiggsWatchState {
  exportedAt: string;
  preferences?: BackendPreferences;
}

export interface LookupCandidate {
  provider: 'anilist' | 'tmdb' | 'itunes';
  id: string;
  category: MainCategory;
  title: string;
  altTitles?: string[];
  year?: number;
  format?: string;
  countryOfOrigin?: string;
  subcategory: string;
  coverUrl?: string;
  hasBannerImage?: boolean;
  episodes?: number | null;
  chapters?: number | null;
  labels?: string[];
  status?: string;
}

export interface LookupDetailPart {
  label: string;
  current: number;
  total: number | null;
  order: number;
}

export interface LookupDetail {
  provider: 'anilist' | 'tmdb' | 'itunes';
  id: string;
  category: MainCategory;
  title: string;
  altTitles?: string[];
  year?: number;
  format?: string;
  countryOfOrigin?: string;
  subcategory: string;
  coverUrl?: string;
  hasBannerImage?: boolean;
  labels: string[];
  parts: LookupDetailPart[];
  relatedExternalIds?: string[];
  seasonExternalIds?: string[];
}

async function requestJson<T>(
  input: string,
  init?: RequestInit
): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(input, { ...init, headers });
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
}

export const apiClient = {
  bootstrap(): Promise<BootstrapResponse> {
    return requestJson<BootstrapResponse>('/api/v1/bootstrap');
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
    fallbackCoverUrl?: string;
    streamUrl?: string;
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
      fallbackCoverUrl: string;
      streamUrl: string;
    }>
  ): Promise<MediaEntry> {
    return requestJson<MediaEntry>(`/api/v1/media/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  deleteMedia(id: string): Promise<void> {
    return requestJson<void>(`/api/v1/media/${encodeURIComponent(id)}`, {
      method: 'DELETE',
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
    q: string
  ): Promise<{ results: LookupCandidate[] }> {
    return requestJson<{ results: LookupCandidate[] }>(
      `/api/v1/lookup?category=${encodeURIComponent(category)}&q=${encodeURIComponent(q)}`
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
};
