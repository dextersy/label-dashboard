import { Domain, Brand } from '../models';

/** Thrown when neither the brand nor its parents have a domain */
class NoBrandDomainError extends Error {}

const protocol = (d: string) => d.split(':')[0] === 'localhost' ? 'http' : 'https';

/**
 * Get the frontend URL for a brand by finding its first available domain
 * @param brandId - The brand ID to get the domain for
 * @returns Promise<string> - The full HTTPS URL for the brand's domain
 * @throws Error if no domains are found for the brand
 */
export const getBrandFrontendUrl = async (brandId: number): Promise<string> => {
  // First try the primary domain
  const primaryDomain = await Domain.findOne({
    where: {
      brand_id: brandId,
      is_primary: true,
    }
  });

  if (primaryDomain) {
    return `${protocol(primaryDomain.domain_name)}://${primaryDomain.domain_name}`;
  }

  // Fall back to any verified domain
  const verifiedDomain = await Domain.findOne({
    where: {
      brand_id: brandId,
      status: 'Connected'
    }
  });
  
  if (verifiedDomain) {
    return `${protocol(verifiedDomain.domain_name)}://${verifiedDomain.domain_name}`;
  }
  
  // Fallback to any domain if no verified domain exists
  const anyDomain = await Domain.findOne({
    where: { brand_id: brandId }
  });
  
  if (anyDomain) {
    return `${protocol(anyDomain.domain_name)}://${anyDomain.domain_name}`;
  }
  
  // Fall back to parent brand's domain (for organizer sub-brands that inherit the platform domain)
  const brand = await Brand.findByPk(brandId, { attributes: ['parent_brand'] });
  if (brand?.parent_brand) {
    return getBrandFrontendUrl(brand.parent_brand);
  }

  // Throw error instead of falling back to environment variable
  throw new NoBrandDomainError(`No domains found for brand ID ${brandId}`);
};

/**
 * Same as getBrandFrontendUrl, but returns null if there is no domain. Use it before saving anything
 * that needs an emailed link, such as an invite, so a missing domain doesn't leave it half done.
 */
export const findBrandFrontendUrl = async (brandId: number): Promise<string | null> => {
  try {
    return await getBrandFrontendUrl(brandId);
  } catch (error) {
    if (error instanceof NoBrandDomainError) return null;
    throw error;
  }
};

/**
 * Get brand ID from the requesting domain or referer URL
 * @param domainOrUrl - The domain (e.g., 'example.com') or full URL (e.g., 'https://example.com/path')
 * @returns Promise<number | null> - The brand ID associated with the domain, or null if not found
 */
export const getBrandIdFromDomain = async (domainOrUrl: string): Promise<number | null> => {
  if (!domainOrUrl) {
    return null;
  }

  let cleanDomain: string;

  // Check if it's a full URL (contains protocol)
  if (domainOrUrl.includes('://')) {
    try {
      const url = new URL(domainOrUrl);
      cleanDomain = url.hostname;
    } catch (error) {
      console.error('Invalid URL provided to getBrandIdFromDomain:', domainOrUrl);
      return null;
    }
  } else {
    // It's just a domain, remove port number if present (e.g., 'localhost:4200' -> 'localhost')
    cleanDomain = domainOrUrl.split(':')[0];
  }

  // Find domain record and include brand information
  const domainRecord = await Domain.findOne({
    where: { 
      domain_name: cleanDomain
    },
    include: [{
      model: Brand,
      as: 'brand',
      attributes: ['id']
    }]
  });

  return domainRecord?.brand?.id || null;
};