import { BadRequestException } from '@nestjs/common';
import { PuzzleContentService } from './puzzle-content.service';

describe('PuzzleContentService', () => {
  let service: PuzzleContentService;
  const base = { title: 'Base', instructions: 'Solve it', hints: [] };
  const fr = { title: 'Titre', instructions: 'Resolvez', hints: [] };

  beforeEach(() => {
    service = new PuzzleContentService();
  });

  it('serves the requested, regional or default locale (#515)', () => {
    service.review(service.submitTranslation('p1', 'fr', fr).id, 'rev', true);
    expect(service.getText('p1', 'fr-CA,fr;q=0.9', 'en', base)).toEqual(fr);
    expect(service.getText('p1', 'de', 'en', base)).toEqual(base);
  });

  it('only serves approved translations and records the reviewer (#516)', () => {
    const t = service.submitTranslation('p1', 'fr', fr);
    expect(service.getText('p1', 'fr', 'en', base)).toEqual(base);
    const reviewed = service.review(t.id, 'alice', true);
    expect(reviewed).toMatchObject({ status: 'approved', reviewer: 'alice' });
    expect(reviewed.reviewedAt).toBeInstanceOf(Date);
    expect(service.getText('p1', 'fr', 'en', base)).toEqual(fr);
  });

  it('redeems promo codes once per player within the limit (#517)', () => {
    service.createPromo('SPRING', '100 coins', 1, new Date(Date.now() + 60000));
    expect(service.redeem('SPRING', 'u1')).toBe('100 coins');
    expect(() => service.redeem('SPRING', 'u1')).toThrow(BadRequestException);
    expect(() => service.redeem('SPRING', 'u2')).toThrow('usage limit');
    service.createPromo('OLD', 'pack', 5, new Date(Date.now() - 1000));
    expect(() => service.redeem('OLD', 'u1')).toThrow('invalid or expired');
  });

  it('tracks recently played and favorites (#525)', () => {
    service.recordOpened('u1', 'a');
    service.recordOpened('u1', 'b');
    service.recordOpened('u1', 'a');
    service.setFavorite('u1', 'b', true);
    expect(service.getQuickAccess('u1')).toEqual({ recentlyPlayed: ['a', 'b'], favorites: ['b'] });
    service.setFavorite('u1', 'b', false);
    expect(service.getQuickAccess('u1').favorites).toEqual([]);
  });
});
