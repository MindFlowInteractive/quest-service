import { AgeBand, AgeRestrictedFeature, isFeatureAllowed } from './age-gating.policy';

describe('age-gating.policy', () => {
  it('blocks chat, purchases, and UGC for under-13 users', () => {
    expect(isFeatureAllowed(AgeBand.UNDER_13, AgeRestrictedFeature.CHAT)).toBe(false);
    expect(isFeatureAllowed(AgeBand.UNDER_13, AgeRestrictedFeature.PURCHASES)).toBe(false);
    expect(
      isFeatureAllowed(AgeBand.UNDER_13, AgeRestrictedFeature.USER_GENERATED_CONTENT),
    ).toBe(false);
  });

  it('allows chat but blocks purchases and UGC for ages 13-17', () => {
    expect(isFeatureAllowed(AgeBand.AGE_13_17, AgeRestrictedFeature.CHAT)).toBe(true);
    expect(isFeatureAllowed(AgeBand.AGE_13_17, AgeRestrictedFeature.PURCHASES)).toBe(false);
    expect(
      isFeatureAllowed(AgeBand.AGE_13_17, AgeRestrictedFeature.USER_GENERATED_CONTENT),
    ).toBe(false);
  });

  it('allows all restricted features for adults', () => {
    expect(isFeatureAllowed(AgeBand.AGE_18_PLUS, AgeRestrictedFeature.CHAT)).toBe(true);
    expect(isFeatureAllowed(AgeBand.AGE_18_PLUS, AgeRestrictedFeature.PURCHASES)).toBe(true);
    expect(
      isFeatureAllowed(AgeBand.AGE_18_PLUS, AgeRestrictedFeature.USER_GENERATED_CONTENT),
    ).toBe(true);
  });

  it('defaults unknown/missing age band to adult policy', () => {
    expect(isFeatureAllowed(undefined, AgeRestrictedFeature.PURCHASES)).toBe(true);
    expect(isFeatureAllowed('UNKNOWN', AgeRestrictedFeature.CHAT)).toBe(true);
  });
});
