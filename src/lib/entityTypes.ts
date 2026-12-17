/** Shared shapes for the project and model drill-down API routes. */

import type { Tokens } from './types';

export type EntityTimelinePoint = {
  /** Local hour of day, `00`–`23`. */
  hour: string;
  tokens: number;
};

export type EntitySessionRow = {
  id: string;
  title: string;
  tokens: number;
  cost: number;
  startedAt: string;
  durationMs: number;
};

export type ProjectModelRow = {
  provider: string;
  model: string;
  variant: string;
  tokens: Tokens;
  cost: number;
  messages: number;
};

export type ProjectDetail = {
  slug: string;
  /** Display name from the cache's project names, or the slug. */
  name: string;
  /** Distinct sessions with a message row in the window. */
  sessions: number;
  /** Message rows in the window. */
  messages: number;
  /** ISO timestamp of the newest message in the window. */
  lastUsed: string;
  tokens: Tokens;
  /** Cost under both cards, whatever `?card=` asked for. */
  cost: { estimated: number; metered: number };
  /** 24 entries, local midnight to 23:00, zero-filled. */
  timeline: EntityTimelinePoint[];
  /** One row per (provider, model, variant), active-card cost, biggest first. */
  models: ProjectModelRow[];
  /** Up to 8 sessions by tokens, active-card cost. */
  topSessions: EntitySessionRow[];
};

export type ModelProviderRow = {
  provider: string;
  tokens: Tokens;
  cost: number;
  messages: number;
  /** 0-1 share of the model's tokens. */
  share: number;
};

export type ModelVariantRow = {
  variant: string;
  tokens: Tokens;
  cost: number;
  messages: number;
  /** 0-1 share of the model's tokens. */
  share: number;
};

export type ModelDetail = {
  /** Canonical model spelling, as stored by the busiest rows. */
  model: string;
  /** Distinct lowercased providers, biggest first. */
  providers: string[];
  /** Distinct variants (`''` when none), biggest first. */
  variants: string[];
  /** Distinct sessions with a message row in the window. */
  sessions: number;
  messages: number;
  /** ISO timestamp of the oldest message in the window. */
  startedAt: string;
  /** ISO timestamp of the newest message in the window. */
  endedAt: string;
  tokens: Tokens;
  /** Cost under both cards, whatever `?card=` asked for. */
  cost: { estimated: number; metered: number };
  /** 24 entries, local midnight to 23:00, zero-filled. */
  timeline: EntityTimelinePoint[];
  byProvider: ModelProviderRow[];
  byVariant: ModelVariantRow[];
  /** Up to 8 sessions by tokens, active-card cost. */
  topSessions: {
    id: string;
    title: string;
    project: string;
    tokens: number;
    cost: number;
    startedAt: string;
    durationMs: number;
  }[];
};
