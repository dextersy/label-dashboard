import Brand from '../models/Brand';
import Plan from '../models/Plan';
import BrandPlan from '../models/BrandPlan';

export const BRAND_FEATURES = [
  'feature_music_workspace',
  'feature_campaigns_workspace',
  'feature_merch_workspace',
  'feature_sublabels',
  'feature_artist_profiles',
  'feature_music_releases',
] as const;

type BrandFeature = typeof BRAND_FEATURES[number];
export type BrandFeatures = Record<BrandFeature, boolean>;
/** null = no override, follow the plan */
export type BrandFeatureOverrides = Record<BrandFeature, boolean | null>;

// For labels without a plan
const NO_PLAN_FEATURES: BrandFeatures = {
  feature_music_workspace: true,
  feature_campaigns_workspace: true,
  feature_merch_workspace: false,
  feature_sublabels: false,
  feature_artist_profiles: true,
  feature_music_releases: true,
};

const mapFeatures = <T>(value: (feature: BrandFeature) => T) =>
  Object.fromEntries(BRAND_FEATURES.map(feature => [feature, value(feature)])) as Record<BrandFeature, T>;

export const getPlanFeatures = async (brandId: number): Promise<BrandFeatures> => {
  const brandPlan = await BrandPlan.findOne({
    where: { brand_id: brandId },
    attributes: ['id', 'plan_id'],
    include: [{ model: Plan, as: 'plan', attributes: ['id', ...BRAND_FEATURES] }],
  });
  const plan = brandPlan?.plan;
  return plan ? mapFeatures(feature => plan[feature]) : NO_PLAN_FEATURES;
};

/** The brand must have been loaded with the BRAND_FEATURES columns. */
export const getFeatureOverrides = (brand: Brand): BrandFeatureOverrides =>
  mapFeatures(feature => brand[feature] ?? null);

/**
 * What the label can actually use: the override set by its parent label, or else its plan.
 * Always use this instead of reading brand.feature_*, which is only the override.
 */
export const getEffectiveFeatures = async (brand: Brand): Promise<BrandFeatures> => {
  const plan = await getPlanFeatures(brand.id);
  const overrides = getFeatureOverrides(brand);
  const features = mapFeatures(feature => overrides[feature] ?? plan[feature]);
  // The music workspace is empty without either of these
  features.feature_music_workspace &&= features.feature_artist_profiles || features.feature_music_releases;
  return features;
};
