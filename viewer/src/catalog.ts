import type { ComponentType } from 'react';

export type CatalogToken = { path: string; value: string; tier: number; source: string; href: string; type?: string };
export type CatalogCard = {
  tokens: CatalogToken[];
  source: string;
  sourceHref: string;
  sourcePath: string;
  lifecycle: string;
  title?: string;
  alias?: string;
  textOnly?: string;
  statusReference?: { component: string; action: string };
  glyph?: {
    name: string;
    inGallery: boolean;
    meanings: string[];
    harnessStatus?: string;
    profiles: Array<{
      profile: string;
      label: string;
      markup: string;
      inlineSize: string;
      blockSize: string;
      frame: number[];
      art?: number[];
      source: string;
      sourceHref: string;
      sourceNote?: string;
      strokeNote?: string;
      derivedFrom?: string;
      degrees?: number;
    }>;
  };
  specimen?: {
    path: string;
    type?: string;
    rawValue: unknown;
    spring?: Record<string, number>;
  };
  assembled?: {
    kind: 'material' | 'cloud' | 'focus';
    texture?: string;
    reduced?: boolean;
    state?: string;
    recipe: string;
    variant: string;
    selector?: string;
    reads: string[];
  };
  record?: {
    description?: string;
    status: string;
    slots?: string[];
    variants?: Record<string, Array<string | boolean>>;
    states?: string[];
    skipReason?: string;
    incomplete: boolean;
  };
};
export type CatalogFamily = {
  path: string;
  title: string;
  lifecycle: string;
  states: string[];
  cards: Record<string, CatalogCard>;
  inventory?: boolean;
  recipe: string;
  componentName?: string;
  skipReason?: string;
  incomplete: boolean;
};
export type CatalogCategory = { name: string; families: CatalogFamily[] };
export type CatalogTier = { file: string; id: string; title: string; categories: CatalogCategory[] };
export type ViewerCatalog = {
  build: { commit: string; repository: string };
  tiers: CatalogTier[];
  draftCount: number;
  oldestDraftDays: number | null;
  gaps: Array<{ entry: string; reason: string }>;
};
export type ComponentCatalog = Record<string, ComponentType<Record<string, unknown>>>;
