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
  'feature_events',
  'feature_fundraisers',
  'feature_press_campaigns',
  'feature_sync_licensing',
] as const;

// These have no toggle of their own: they are on when any of their features is
export const WORKSPACE_FEATURES = {
  feature_music_workspace: ['feature_artist_profiles', 'feature_music_releases'],
  feature_campaigns_workspace: ['feature_events', 'feature_fundraisers', 'feature_press_campaigns', 'feature_sync_licensing'],
} as const;

export const WORKSPACES = Object.keys(WORKSPACE_FEATURES) as (keyof typeof WORKSPACE_FEATURES)[];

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
  feature_events: true,
  feature_fundraisers: true,
  feature_press_campaigns: true,
  feature_sync_licensing: true,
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
  if (!plan) return { ...NO_PLAN_FEATURES };

  const features = mapFeatures(feature => plan[feature]);
  // A plan without a workspace doesn't include its features either
  for (const workspace of WORKSPACES) {
    for (const feature of WORKSPACE_FEATURES[workspace]) features[feature] &&= plan[workspace];
  }
  return features;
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
  for (const workspace of WORKSPACES) {
    // Sync licensing pitches the label's own songs. It comes after music in WORKSPACES, so this is already known.
    if (workspace === 'feature_campaigns_workspace') features.feature_sync_licensing &&= features.feature_music_workspace;
    // Only signup turns a whole workspace off
    features[workspace] = overrides[workspace] !== false && WORKSPACE_FEATURES[workspace].some(feature => features[feature]);
  }
  return features;
};
