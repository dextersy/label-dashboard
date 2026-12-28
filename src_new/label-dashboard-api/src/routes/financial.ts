import { forNonAdmins, requireArtistAccess, requireArtistPermission, requireQueryArtistAccess } from '../middleware/artistAccess';
import { Router } from 'express';
import multer from 'multer';
import {
  addEarning,
  bulkAddEarnings,
  previewCsvForEarnings,
  previewLoyverseEarnings,
  previewWoocommerceEarnings,
  getEarnings,
  getEarningById,
  getEarningsByArtist,
  addRoyalty,
  getRoyalties,
  addPayment,
  getPayments,
  getPaymentById,
  getPaymentsByArtist,
  getFinancialSummary,
  getWalletBalance,
  getAdminEarningsSummary,
  getAdminPaymentsRoyaltiesSummary,
  getAdminBalanceSummary,
  getAdminRecuperableExpenses,
  getArtistsReadyForPayment,
  payAllBalances,
  downloadEarningsCSV,
  downloadRoyaltiesCSV,
  getSongEarningsBreakdown,
  getSongCollaboratorRoyalties,
  updateSongCollaboratorRoyalties,
  inheritSongCollaboratorRoyalties,
  getAdminEarningsList,
  getAdminRecuperableExpenseSummary,
  getAdminPaymentsRoyaltiesArtists,
  getAdminRecuperableExpenseFlow,
  getAdminRecuperableExpenseFlowDetails,
  getAdminRecuperableExpenseFlowDetailsProduct,
  updatePaymentStatus
} from '../controllers/financialController';
import { searchEarningTargets } from '../controllers/productController';
import { authenticateToken, requireAdmin } from '../middleware/auth';

// Configure multer for CSV file uploads
const upload = multer({ 
  storage: multer.memoryStorage(),
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'text/csv' || file.mimetype === 'application/csv' || file.originalname.endsWith('.csv')) {
      cb(null, true);
    } else {
      cb(new Error('Only CSV files are allowed'));
    }
  },
  limits: {
    fileSize: 5 * 1024 * 1024 // 5MB limit
  }
});

const router = Router();

// All routes require authentication
router.use(authenticateToken);
router.param('artist_id', requireArtistAccess);

// Earning targets (releases + products autocomplete)
router.get('/earning-targets', requireAdmin, searchEarningTargets);

// Earnings management
router.post('/earnings', requireAdmin, addEarning);
router.post('/earnings/bulk', requireAdmin, bulkAddEarnings);
router.post('/earnings/preview-csv', requireAdmin, upload.single('csv_file'), previewCsvForEarnings);
router.post('/earnings/preview-loyverse', requireAdmin, previewLoyverseEarnings);
router.post('/earnings/preview-woocommerce', requireAdmin, previewWoocommerceEarnings);
router.get('/earnings/csv', requireQueryArtistAccess('can_view_royalties'), downloadEarningsCSV); // CSV route before :id route
router.get('/earnings', requireAdmin, getEarnings);
router.get('/earnings/:id', getEarningById);
router.get('/artists/:artist_id/earnings', requireArtistPermission('can_view_royalties'), getEarningsByArtist);

// Royalties management
router.post('/royalties', requireAdmin, addRoyalty);
router.get('/royalties/csv', requireQueryArtistAccess('can_view_royalties'), downloadRoyaltiesCSV); // CSV route before any parameterized routes
router.get('/royalties', requireQueryArtistAccess('can_view_royalties'), getRoyalties);

// Payments management
router.post('/payments', requireAdmin, addPayment);
// Admins also see payments their label made to artists that are now in another label
router.get('/payments', forNonAdmins(requireQueryArtistAccess('can_view_payments')), getPayments);
router.get('/payments/:id', getPaymentById);
router.patch('/payments/:id/status', requireAdmin, updatePaymentStatus);
router.get('/artists/:artist_id/payments', requireArtistPermission('can_view_payments'), getPaymentsByArtist);


// Song-level earnings and collaborator royalties
router.get('/releases/:release_id/song-earnings', getSongEarningsBreakdown);
router.get('/releases/:release_id/song-collaborator-royalties', getSongCollaboratorRoyalties);
router.put('/releases/:release_id/song-collaborator-royalties', requireAdmin, updateSongCollaboratorRoyalties);
router.post('/releases/:release_id/song-collaborator-royalties/inherit', requireAdmin, inheritSongCollaboratorRoyalties);

// Financial summary
router.get('/summary', requireQueryArtistAccess('can_view_payments', 'can_view_royalties'), getFinancialSummary);

// Wallet balance
router.get('/wallet/balance', requireAdmin, getWalletBalance);

// Admin summary endpoints
router.get('/admin/earnings-summary', requireAdmin, getAdminEarningsSummary);
router.get('/admin/payments-royalties-summary', requireAdmin, getAdminPaymentsRoyaltiesSummary);
router.get('/admin/balance-summary', requireAdmin, getAdminBalanceSummary);
router.get('/admin/recuperable-expenses', requireAdmin, getAdminRecuperableExpenses);
router.get('/admin/artists-ready-for-payment', requireAdmin, getArtistsReadyForPayment);
router.post('/admin/pay-all-balances', requireAdmin, payAllBalances);
router.get('/admin/earnings-list', requireAdmin, getAdminEarningsList);
router.get('/admin/recuperable-expense-summary', requireAdmin, getAdminRecuperableExpenseSummary);
router.get('/admin/payments-royalties-artists', requireAdmin, getAdminPaymentsRoyaltiesArtists);
router.get('/admin/recuperable-expense-flow', requireAdmin, getAdminRecuperableExpenseFlow);
router.get('/admin/recuperable-expense-flow/product/:productId/details', requireAdmin, getAdminRecuperableExpenseFlowDetailsProduct);
router.get('/admin/recuperable-expense-flow/:releaseId/details', requireAdmin, getAdminRecuperableExpenseFlowDetails);

export default router;