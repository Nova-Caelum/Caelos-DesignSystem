import type { ComponentType } from 'react';

export type CatalogToken = { path: string; value: string; tier: number; source: string; href: string; type?: string };
export type FigmaCardData = {
  path: string;
  family: string;
  title: string;
  readout: string;
  readoutSize: number;
  hasReadout?: boolean;
  hasSpecimen?: boolean;
  specimenHeight?: number;
  sourceLines?: number;
  sections?: string[];
  blocks?: Array<{ role: string; text?: string; size?: number; labels?: string[] }>;
  status: string;
  source: string;
  construction?: string;
  evidence?: string;
  usedBy?: string;
  former?: string;
};
export type CatalogCard = {
  tokens: CatalogToken[];
  source: string;
  sourceHref: string;
  sourcePath: string;
  lifecycle: string;
  title?: string;
  figma?: FigmaCardData;
  /** What a component written from a recipe card gets. An older component gets its state as `variant`. */
  props?: Record<string, unknown>;
  /** A component that is drawn here and does not run. */
  still?: boolean;
  figmaSpecimen?: {
    kind: 'gap' | 'separator' | 'relationship' | 'surface-layer';
    axis?: 'horizontal' | 'vertical';
    relationship?: 'stack' | 'inline' | 'fields' | 'inset';
    setting?: string;
    layer?: string;
  };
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
  /** Daniel signed the component off. */
  canon?: { since: string; href: string };
  states: string[];
  cards: Record<string, CatalogCard>;
  inventory?: boolean;
  recipe: string;
  componentName?: string;
  skipReason?: string;
  leftOut?: Array<{ glyph: string; reason: string }>;
  incomplete: boolean;
  figma?: {
    name: string;
    id?: string;
    kind?: 'standard' | 'artwork';
    identityName?: string;
    identityLines?: string;
    variantsGap?: 'standard' | 'spacious';
    artworkWidth?: number;
    lines?: string[][];
    items?: Array<{ proofShift?: number } & (
      | { kind: 'line'; cards: Array<{ state: string }> }
      | { kind: 'card'; card: { state: string } }
      | { kind: 'label'; text: string }
      | { kind: 'block'; name: string; inset?: 'standard'; texts: Array<{ text: string }> }
    )>;
  };
};
export type CatalogCategory = {
  name: string;
  families: CatalogFamily[];
  figma?: { name: string; column: number; heading: string; description: string; status: string };
};
export type CatalogTier = {
  file: string;
  id: string;
  title: string;
  categories: CatalogCategory[];
  figma?: {
    page: string;
    guide?: [
      { text: string; size: number; tone: 'primary' | 'supporting' },
      { text: string; size: number; tone: 'primary' | 'supporting' },
      { text: string; size: number; tone: 'primary' | 'supporting' },
    ];
    columns: number;
    controlsLayout?: boolean;
    columnTops?: number[];
  };
};
export type ViewerCatalog = {
  build: { commit: string; repository: string };
  tiers: CatalogTier[];
  draftCount: number;
  oldestDraftDays: number | null;
  gaps: Array<{ entry: string; reason: string }>;
};
export type ComponentCatalog = Record<string, ComponentType<Record<string, unknown>>>;
