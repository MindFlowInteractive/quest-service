import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';

export interface PuzzleText { title: string; instructions: string; hints: string[] }
export interface Translation { id: number; puzzleId: string; locale: string; text: PuzzleText; status: 'pending' | 'approved' | 'rejected'; reviewer?: string; reviewedAt?: Date }
export interface PromoCode { reward: string; limit: number; expiresAt: Date; used: number; disabled: boolean; redeemedBy: Set<string> }

@Injectable()
export class PuzzleContentService {
  static readonly RECENT_LIMIT = 20;
  private translations: Translation[] = [];
  private promos = new Map<string, PromoCode>();
  private recent = new Map<string, string[]>();
  private favorites = new Map<string, Set<string>>();
  // #515: fallback chain requested -> regional -> default locale; only approved translations are served (#516)
  getText(puzzleId: string, acceptLanguage: string | undefined, defaultLocale: string, defaultText: PuzzleText): PuzzleText {
    const requested = (acceptLanguage ?? '').split(',')[0].split(';')[0].trim().toLowerCase();
    const approved = this.translations.filter((t) => t.puzzleId === puzzleId && t.status === 'approved');
    const locales = [requested, requested.split('-')[0], defaultLocale.toLowerCase()].filter(Boolean);
    for (const locale of locales) { const hit = approved.find((t) => t.locale.toLowerCase() === locale); if (hit) return hit.text; }
    return defaultText;
  }
  // #516: submissions stay pending until a reviewer approves/rejects; reviewer + timestamp recorded
  submitTranslation(puzzleId: string, locale: string, text: PuzzleText): Translation {
    const t: Translation = { id: this.translations.length + 1, puzzleId, locale, text, status: 'pending' };
    this.translations.push(t);
    return t;
  }
  review(id: number, reviewer: string, approve: boolean): Translation {
    const t = this.translations.find((x) => x.id === id);
    if (!t) throw new NotFoundException('Translation not found');
    return Object.assign(t, { status: approve ? 'approved' : 'rejected', reviewer, reviewedAt: new Date() });
  }
  // #517: expiry, global limit and once-per-player, checked and updated synchronously (no interleaving)
  createPromo(code: string, reward: string, limit: number, expiresAt: Date): void { this.promos.set(code, { reward, limit, expiresAt, used: 0, disabled: false, redeemedBy: new Set() }); }
  disablePromo(code: string): void { const p = this.promos.get(code); if (p) p.disabled = true; }
  redeem(code: string, playerId: string, now = new Date()): string {
    const p = this.promos.get(code);
    if (!p || p.disabled || p.expiresAt <= now) throw new BadRequestException('Promo code is invalid or expired');
    if (p.redeemedBy.has(playerId)) throw new BadRequestException('Promo code already redeemed');
    if (p.used >= p.limit) throw new BadRequestException('Promo code usage limit reached');
    p.used++;
    p.redeemedBy.add(playerId);
    return p.reward;
  }
  // #525: recently played (latest first, capped) and favorites, returned together
  recordOpened(playerId: string, puzzleId: string): void { this.recent.set(playerId, [puzzleId, ...(this.recent.get(playerId) ?? []).filter((id) => id !== puzzleId)].slice(0, PuzzleContentService.RECENT_LIMIT)); }
  setFavorite(playerId: string, puzzleId: string, favorite: boolean): void { const f = this.favorites.get(playerId) ?? new Set<string>(); if (favorite) f.add(puzzleId); else f.delete(puzzleId); this.favorites.set(playerId, f); }
  getQuickAccess(playerId: string) { return { recentlyPlayed: this.recent.get(playerId) ?? [], favorites: [...(this.favorites.get(playerId) ?? [])] }; }
}
