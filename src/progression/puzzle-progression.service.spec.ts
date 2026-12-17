import { BadRequestException } from '@nestjs/common';
import { PuzzleProgressionService } from './puzzle-progression.service';

describe('PuzzleProgressionService', () => {
  let service: PuzzleProgressionService;
  const exists = (id: string) => ['a', 'b', 'c'].includes(id);

  beforeEach(() => {
    service = new PuzzleProgressionService();
  });

  it('caps free attempts per local day and resets the next day (#511)', () => {
    const day1 = new Date('2026-01-01T10:00:00Z');
    for (let i = 0; i < 5; i++) service.recordAttempt('p1', 'free', 0, day1);
    expect(() => service.recordAttempt('p1', 'free', 0, day1)).toThrow(BadRequestException);
    expect(service.recordAttempt('p1', 'free', 0, new Date('2026-01-02T00:30:00Z'))).toBe(1);
    expect(service.recordAttempt('p2', 'premium', 0, day1)).toBe(1);
  });

  it('stores prerequisites and rejects unknown puzzles (#512)', () => {
    service.addPrerequisite('b', 'a', exists);
    expect(service.getPrerequisites('b')).toEqual(['a']);
    expect(() => service.addPrerequisite('b', 'zzz', exists)).toThrow(BadRequestException);
    service.removePrerequisite('b', 'a');
    expect(service.getPrerequisites('b')).toEqual([]);
  });

  it('reports missing prerequisites and refreshes after a completion (#513)', () => {
    service.addPrerequisite('b', 'a', exists);
    expect(service.getUnlockState('p1', ['a', 'b'], [])).toEqual({ a: [], b: ['a'] });
    service.recordCompletion('p1');
    expect(service.getUnlockState('p1', ['a', 'b'], ['a'])).toEqual({ a: [], b: [] });
  });

  it('rejects cycles with the path and integrity check finds none (#514)', () => {
    service.addPrerequisite('b', 'a', exists);
    service.addPrerequisite('c', 'b', exists);
    expect(() => service.addPrerequisite('a', 'c', exists)).toThrow('a -> c -> b -> a');
    expect(service.checkIntegrity()).toEqual([]);
  });
});
