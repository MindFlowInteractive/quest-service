export enum AgeBand {
  UNDER_13 = 'UNDER_13',
  AGE_13_17 = 'AGE_13_17',
  AGE_18_PLUS = 'AGE_18_PLUS',
}

export enum AgeRestrictedFeature {
  CHAT = 'CHAT',
  PURCHASES = 'PURCHASES',
  USER_GENERATED_CONTENT = 'USER_GENERATED_CONTENT',
}

const POLICY: Record<AgeBand, Record<AgeRestrictedFeature, boolean>> = {
  [AgeBand.UNDER_13]: {
    [AgeRestrictedFeature.CHAT]: false,
    [AgeRestrictedFeature.PURCHASES]: false,
    [AgeRestrictedFeature.USER_GENERATED_CONTENT]: false,
  },
  [AgeBand.AGE_13_17]: {
    [AgeRestrictedFeature.CHAT]: true,
    [AgeRestrictedFeature.PURCHASES]: false,
    [AgeRestrictedFeature.USER_GENERATED_CONTENT]: false,
  },
  [AgeBand.AGE_18_PLUS]: {
    [AgeRestrictedFeature.CHAT]: true,
    [AgeRestrictedFeature.PURCHASES]: true,
    [AgeRestrictedFeature.USER_GENERATED_CONTENT]: true,
  },
};

export function isFeatureAllowed(
  ageBand: string | null | undefined,
  feature: AgeRestrictedFeature,
): boolean {
  const band = (ageBand as AgeBand) || AgeBand.AGE_18_PLUS;
  const policy = POLICY[band] ?? POLICY[AgeBand.AGE_18_PLUS];
  return policy[feature];
}

export function ageBandLabel(ageBand: string | null | undefined): AgeBand {
  const band = (ageBand as AgeBand) || AgeBand.AGE_18_PLUS;
  return POLICY[band] ? band : AgeBand.AGE_18_PLUS;
}
