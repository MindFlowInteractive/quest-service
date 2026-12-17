import { SetMetadata } from '@nestjs/common';
import { AgeRestrictedFeature } from './age-gating.policy';

export const AGE_RESTRICTED_FEATURE_KEY = 'age_restricted_feature';

export const RequireAgeFeature = (feature: AgeRestrictedFeature) =>
  SetMetadata(AGE_RESTRICTED_FEATURE_KEY, feature);
