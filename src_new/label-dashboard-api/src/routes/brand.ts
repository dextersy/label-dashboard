import express from 'express';
import { getBrandByDomain, getBrandSettings, updateBrandSettings, uploadLogo, uploadFavicon, getServerIp, getDomains, addDomain, deleteDomain, verifyDomain, setPrimaryDomain, getChildBrands, createSublabel, assignSublabelPlan, getFeeSettings, updateFeeSettings, getFeatureToggles, updateFeatureToggles, deactivateBrand } from '../controllers/brandController';
import { testLoyverseConnection, testWoocommerceConnection } from '../controllers/integrationController';
import { addLabelPaymentMethod, getLabelPaymentMethods, updateLabelPaymentMethod, setDefaultLabelPaymentMethod, deleteLabelPaymentMethod, addLabelPayment, getLabelPayments, getLabelPaymentById, updateLabelPaymentStatus, getLabelPayoutSettings, updateLabelPayoutSettings } from '../controllers/labelPaymentController';
import { getLabelFinanceDashboard, getLabelFinanceBreakdown } from '../controllers/labelFinanceController';
import { getSupportedBanks } from '../controllers/paymentController';
import { authenticateToken, requireAdmin, requireOwnBrand, requireSuperAdmin } from '../middleware/auth';
import { clearOriginsCache } from '../middleware/csrf';
import { requireOwnOrChildBrand } from '../middleware/brandAccess';

const router = express.Router();

// Public route to get brand settings by domain (used for login page)
router.get('/by-domain', getBrandByDomain);

// Public utility routes
router.get('/supported-banks', getSupportedBanks);

// CSRF/CORS cache refresh route (must be before /:brandId routes to avoid pattern matching)
router.post('/refresh-allowed-origins', authenticateToken, requireAdmin, async (req, res) => {
  await clearOriginsCache();
  res.json({
    message: 'CSRF/CORS allowed origins cache cleared. Will be refreshed on next request.',
    success: true
  });
});

// Protected routes
router.get('/:brandId', authenticateToken, requireAdmin, requireOwnBrand, getBrandSettings);
router.put('/:brandId', authenticateToken, requireAdmin, requireOwnBrand, updateBrandSettings);
router.post('/:brandId/logo', authenticateToken, requireAdmin, requireOwnBrand, ...uploadLogo);
router.post('/:brandId/favicon', authenticateToken, requireAdmin, requireOwnBrand, ...uploadFavicon);

// Domain management routes
router.get('/:brandId/server-ip', authenticateToken, requireAdmin, requireOwnBrand, getServerIp);
router.get('/:brandId/domains', authenticateToken, requireAdmin, requireOwnBrand, getDomains);
router.post('/:brandId/domains', authenticateToken, requireAdmin, requireOwnBrand, addDomain);
router.delete('/:brandId/domains/:domainName', authenticateToken, requireAdmin, requireOwnBrand, deleteDomain);
router.put('/:brandId/domains/:domainName/verify', authenticateToken, requireAdmin, requireOwnOrChildBrand, verifyDomain);
router.put('/:brandId/domains/:domainName/primary', authenticateToken, requireAdmin, requireOwnBrand, setPrimaryDomain);

// Child brands (sublabel) routes
router.get('/:brandId/sublabels', authenticateToken, requireAdmin, requireOwnBrand, getChildBrands);
router.post('/:brandId/sublabels', authenticateToken, requireAdmin, requireOwnBrand, createSublabel);
router.put('/:brandId/sublabels/:sublabelId/plan', authenticateToken, requireSuperAdmin, assignSublabelPlan);
router.post('/:brandId/deactivate', authenticateToken, requireSuperAdmin, deactivateBrand);

// Fee settings routes
router.get('/:brandId/fee-settings', authenticateToken, requireAdmin, requireOwnOrChildBrand, getFeeSettings);
router.put('/:brandId/fee-settings', authenticateToken, requireSuperAdmin, updateFeeSettings);

// Feature toggle routes
router.get('/:brandId/feature-toggles', authenticateToken, requireAdmin, requireOwnOrChildBrand, getFeatureToggles);
router.put('/:brandId/feature-toggles', authenticateToken, requireAdmin, requireOwnOrChildBrand, updateFeatureToggles);

// Payout settings routes
router.get('/:brandId/payout-settings', authenticateToken, requireAdmin, getLabelPayoutSettings);
router.put('/:brandId/payout-settings', authenticateToken, requireAdmin, updateLabelPayoutSettings);

// Label payment methods routes
router.post('/:brandId/payment-methods', authenticateToken, requireAdmin, addLabelPaymentMethod);
router.get('/:brandId/payment-methods', authenticateToken, requireAdmin, getLabelPaymentMethods);
router.put('/:brandId/payment-methods/:id', authenticateToken, requireAdmin, updateLabelPaymentMethod);
router.put('/:brandId/payment-methods/:id/set-default', authenticateToken, requireAdmin, setDefaultLabelPaymentMethod);
router.delete('/:brandId/payment-methods/:id', authenticateToken, requireAdmin, deleteLabelPaymentMethod);

// Label payments routes
router.post('/:brandId/payments', authenticateToken, requireAdmin, addLabelPayment);
router.get('/:brandId/payments', authenticateToken, requireAdmin, getLabelPayments);
router.get('/:brandId/payments/:id', authenticateToken, requireAdmin, getLabelPaymentById);
router.patch('/:brandId/payments/:id/status', authenticateToken, requireAdmin, updateLabelPaymentStatus);

// Integration connection test routes
router.post('/:brandId/integrations/test/loyverse', authenticateToken, requireAdmin, requireOwnBrand, testLoyverseConnection);
router.post('/:brandId/integrations/test/woocommerce', authenticateToken, requireAdmin, requireOwnBrand, testWoocommerceConnection);

// Label finance dashboard routes
router.get('/:brandId/finance/dashboard', authenticateToken, requireAdmin, getLabelFinanceDashboard);
router.get('/:brandId/finance/breakdown', authenticateToken, requireAdmin, getLabelFinanceBreakdown);

export default router;