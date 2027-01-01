import { Request, Response } from 'express';
import { LabelPaymentMethod, LabelPayment, Brand } from '../models';
import { PaymentService } from '../utils/paymentService';
import { notifyPayoutAccountChange } from '../utils/securityLog';

const VALID_PAYOUT_SCHEDULES = ['1st_and_16th', '1st_of_month', 'every_friday'];

interface AuthRequest extends Request {
  user?: any;
}

// LABEL PAYMENT METHODS MANAGEMENT
export const addLabelPaymentMethod = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const {
      type,
      account_name,
      account_number_or_email,
      bank_code,
      is_default_for_brand = false
    } = req.body;

    if (!type || !account_name || !account_number_or_email) {
      return res.status(400).json({ 
        error: 'Type, account name, and account number/email are required' 
      });
    }

    // If this is being set as default, unset other defaults for this brand
    if (is_default_for_brand) {
      await LabelPaymentMethod.update(
        { is_default_for_brand: false },
        { where: { brand_id: req.user.brand_id } }
      );
    }

    const paymentMethod = await LabelPaymentMethod.create({
      brand_id: req.user.brand_id,
      type,
      account_name,
      account_number_or_email,
      bank_code: bank_code || 'N/A',
      is_default_for_brand: is_default_for_brand || false
    });

    notifyPayoutAccountChange(req.user, 'added', paymentMethod);

    res.status(201).json({
      message: 'Label payment method added successfully',
      paymentMethod
    });
  } catch (error) {
    console.error('Add label payment method error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getLabelPaymentMethods = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { brandId } = req.params;
    const targetBrandId = parseInt(brandId as string, 10);

    if (!targetBrandId || isNaN(targetBrandId)) {
      return res.status(400).json({ error: 'Valid brand ID is required' });
    }

    // Allow access if:
    // 1. User is requesting their own brand's payment methods
    // 2. User is requesting a sublabel's payment methods (parent brand access)
    if (targetBrandId !== req.user.brand_id) {
      // Verify that the target brand is a child of the current user's brand
      const targetBrand = await Brand.findOne({
        where: {
          id: targetBrandId,
          parent_brand: req.user.brand_id
        }
      });

      if (!targetBrand) {
        return res.status(404).json({ error: 'Brand not found or not accessible' });
      }
    }

    const paymentMethods = await LabelPaymentMethod.findAll({
      where: { brand_id: targetBrandId },
      order: [['is_default_for_brand', 'DESC'], ['id', 'DESC']]
    });

    res.json({ paymentMethods });
  } catch (error) {
    console.error('Get label payment methods error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const updateLabelPaymentMethod = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { id } = req.params;
    const {
      type,
      account_name,
      account_number_or_email,
      bank_code,
      is_default_for_brand
    } = req.body;

    const paymentMethod = await LabelPaymentMethod.findOne({
      where: { 
        id,
        brand_id: req.user.brand_id 
      }
    });

    if (!paymentMethod) {
      return res.status(404).json({ error: 'Payment method not found' });
    }

    // If this is being set as default, unset other defaults for this brand
    if (is_default_for_brand) {
      await LabelPaymentMethod.update(
        { is_default_for_brand: false },
        { where: { brand_id: req.user.brand_id } }
      );
    }

    await paymentMethod.update({
      type: type || paymentMethod.type,
      account_name: account_name || paymentMethod.account_name,
      account_number_or_email: account_number_or_email || paymentMethod.account_number_or_email,
      bank_code: bank_code !== undefined ? bank_code : paymentMethod.bank_code,
      is_default_for_brand: is_default_for_brand !== undefined ? is_default_for_brand : paymentMethod.is_default_for_brand
    });

    notifyPayoutAccountChange(req.user, 'updated', paymentMethod);

    res.json({
      message: 'Label payment method updated successfully',
      paymentMethod
    });
  } catch (error) {
    console.error('Update label payment method error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const setDefaultLabelPaymentMethod = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { id } = req.params;

    const paymentMethod = await LabelPaymentMethod.findOne({
      where: { 
        id,
        brand_id: req.user.brand_id 
      }
    });

    if (!paymentMethod) {
      return res.status(404).json({ error: 'Payment method not found' });
    }

    // Unset all defaults for this brand
    await LabelPaymentMethod.update(
      { is_default_for_brand: false },
      { where: { brand_id: req.user.brand_id } }
    );

    // Set this one as default
    await paymentMethod.update({ is_default_for_brand: true });

    notifyPayoutAccountChange(req.user, 'default', paymentMethod);

    res.json({
      message: 'Default label payment method set successfully',
      paymentMethod
    });
  } catch (error) {
    console.error('Set default label payment method error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// LABEL PAYMENTS MANAGEMENT
export const addLabelPayment = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { brandId } = req.params; // Get the target sublabel's brand ID from route params
    const targetBrandId = parseInt(brandId as string, 10);

    if (!targetBrandId || isNaN(targetBrandId)) {
      return res.status(400).json({ error: 'Valid brand ID is required' });
    }

    // Verify that the target brand is a child of the current user's brand (security check)
    const targetBrand = await Brand.findOne({
      where: { 
        id: targetBrandId,
        parent_brand: req.user.brand_id 
      }
    });

    if (!targetBrand) {
      return res.status(404).json({ error: 'Sublabel not found or not accessible' });
    }

    const {
      amount,
      description,
      date_paid,
      paid_thru_type,
      paid_thru_account_name,
      paid_thru_account_number,
      payment_method_id,
      reference_number,
      payment_processing_fee,
      manualPayment
    } = req.body;

    if (!amount || amount <= 0 || !date_paid) {
      return res.status(400).json({ 
        error: 'Amount (greater than 0) and date are required' 
      });
    }

    let finalAmount = amount;
    let finalProcessingFee = payment_processing_fee || 0;
    let finalReferenceNumber = reference_number;
    let finalTransferId: string | undefined = undefined;

    // Handle Paymongo payment processing for non-manual payments
    if (payment_method_id && payment_method_id !== '-1' && manualPayment !== '1') {
      try {
        const paymentService = new PaymentService();
        const parentBrand = await Brand.findByPk(req.user.brand_id);

        if (!parentBrand || !parentBrand.paymongo_wallet_id) {
          return res.status(400).json({ error: 'Brand wallet not configured for payments' });
        }

        // Calculate processing fee
        const processingFee = parentBrand.payment_processing_fee_for_payouts || 0;
        const transferAmount = amount - processingFee;

        // Send money through Paymongo
        const callbackUrl = `${process.env.PAYMONGO_CALLBACK_BASE_URL || process.env.SERVER_URL || `http://localhost:${process.env.PORT || 3000}`}/api/public/webhook/transfer`;
        console.log(`[label-payment] callbackUrl: ${callbackUrl}`);
        const transferResult = await paymentService.sendMoneyTransfer(
          req.user.brand_id,
          payment_method_id,
          transferAmount,
          description,
          true, // isLabelPayment = true
          callbackUrl
        );

        if (!transferResult) {
          return res.status(400).json({ error: 'Payment processing failed' });
        }

        finalProcessingFee = processingFee;
        finalReferenceNumber = transferResult.referenceNumber;
        finalTransferId = transferResult.transferId;
      } catch (error) {
        console.error('Paymongo payment error:', error);
        return res.status(500).json({ error: 'Payment processing failed' });
      }
    }

    // Create payment object - prioritize payment_method_id over legacy paid_thru_* fields
    const paymentData: any = {
      brand_id: targetBrandId, // Use the target sublabel's brand ID
      amount: parseFloat(finalAmount.toFixed(2)),
      description,
      date_paid: new Date(date_paid),
      reference_number: finalReferenceNumber,
      payment_processing_fee: finalProcessingFee,
      status: finalTransferId ? 'pending' : 'succeeded',
      paymongo_transfer_id: finalTransferId
    };

    // Set payment_method_id if provided, otherwise fall back to legacy fields
    if (payment_method_id && payment_method_id !== '-1') {
      // Verify payment method belongs to the sublabel (payment methods are stored for the target brand)
      const paymentMethod = await LabelPaymentMethod.findOne({
        where: {
          id: payment_method_id,
          brand_id: targetBrandId  // Changed from req.user.brand_id to targetBrandId
        }
      });

      if (!paymentMethod) {
        return res.status(404).json({ error: 'Payment method not found' });
      }

      paymentData.payment_method_id = payment_method_id;
    } else {
      // Only set legacy fields if no payment_method_id is provided
      paymentData.paid_thru_type = paid_thru_type;
      paymentData.paid_thru_account_name = paid_thru_account_name;
      paymentData.paid_thru_account_number = paid_thru_account_number;
    }

    const payment = await LabelPayment.create(paymentData);

    // Send email notification for manual payments (Paymongo webhooks handle non-manual ones)
    if (!finalTransferId) {
      try {
        const reloadedPayment = await LabelPayment.findByPk(payment.id, {
          include: [
            { model: Brand, as: 'brand', include: [{ model: Brand, as: 'parentBrand' }] },
            { model: LabelPaymentMethod, as: 'paymentMethod', required: false }
          ]
        });
        if (reloadedPayment) {
          const paymentService = new PaymentService();
          await paymentService.notifyLabelPaymentStatus(reloadedPayment, 'succeeded');
        }
      } catch (notifyError) {
        console.error('Failed to send manual label payment notification:', notifyError);
      }
    }

    res.status(201).json({
      message: 'Label payment added successfully',
      payment
    });
  } catch (error) {
    console.error('Add label payment error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getLabelPayments = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { brandId } = req.params;
    const targetBrandId = brandId ? parseInt(brandId as string, 10) : req.user.brand_id;

    // If a specific brandId is provided, verify it's a child brand
    if (brandId && targetBrandId !== req.user.brand_id) {
      const targetBrand = await Brand.findOne({
        where: {
          id: targetBrandId,
          parent_brand: req.user.brand_id
        }
      });

      if (!targetBrand) {
        return res.status(404).json({ error: 'Sublabel not found or not accessible' });
      }
    }

    const { page = '1', limit = '10', sortBy, sortDirection, ...filters } = req.query;

    const pageNum = parseInt(page as string);
    const pageSize = parseInt(limit as string);
    const offset = (pageNum - 1) * pageSize;

    // Build where conditions based on filters
    const where: any = { brand_id: targetBrandId };
    
    // Add search filters
    if (filters.description && filters.description !== '') {
      where.description = { [require('sequelize').Op.like]: `%${filters.description}%` };
    }
    
    if (filters.paid_thru_type && filters.paid_thru_type !== '') {
      where.paid_thru_type = { [require('sequelize').Op.like]: `%${filters.paid_thru_type}%` };
    }
    
    if (filters.amount && filters.amount !== '') {
      where.amount = parseFloat(filters.amount as string);
    }
    
    if (filters.payment_processing_fee && filters.payment_processing_fee !== '') {
      where.payment_processing_fee = parseFloat(filters.payment_processing_fee as string);
    }
    
    if (filters.date_paid && filters.date_paid !== '') {
      // Search by date (exact match for the day)
      const searchDate = new Date(filters.date_paid as string);
      const nextDay = new Date(searchDate);
      nextDay.setDate(nextDay.getDate() + 1);
      
      where.date_paid = {
        [require('sequelize').Op.gte]: searchDate,
        [require('sequelize').Op.lt]: nextDay
      };
    }

    // Build order clause
    let orderClause: any[] = [['date_paid', 'DESC']]; // Default order
    
    if (sortBy && sortDirection) {
      const validSortColumns = ['date_paid', 'description', 'paid_thru_type', 'amount', 'payment_processing_fee'];
      const validDirections = ['asc', 'desc'];
      
      if (validSortColumns.includes(sortBy as string) && validDirections.includes((sortDirection as string).toLowerCase())) {
        orderClause = [[sortBy as string, (sortDirection as string).toUpperCase()]];
      }
    }

    // Get payments with pagination and filters
    const [{ count, rows: payments }, totalAmount, totalProcessingFees] = await Promise.all([
      LabelPayment.findAndCountAll({
        where,
        include: [
          {
            model: LabelPaymentMethod,
            as: 'paymentMethod',
            required: false
          }
        ],
        order: orderClause,
        limit: pageSize,
        offset: offset
      }),
      LabelPayment.sum('amount', { where: { ...where, status: { [require('sequelize').Op.ne]: 'failed' } } }),
      LabelPayment.sum('payment_processing_fee', { where: { ...where, status: { [require('sequelize').Op.ne]: 'failed' } } })
    ]);

    const totalPages = Math.ceil(count / pageSize);

    res.json({
      payments,
      totalAmount: totalAmount || 0,
      totalProcessingFees: totalProcessingFees || 0,
      pagination: {
        current_page: pageNum,
        total_pages: totalPages,
        total_count: count,
        per_page: pageSize,
        has_next: pageNum < totalPages,
        has_prev: pageNum > 1
      }
    });
  } catch (error) {
    console.error('Get label payments error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getLabelPaymentById = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { brandId, id } = req.params;
    const targetBrandId = brandId ? parseInt(brandId as string, 10) : req.user.brand_id;

    // If a specific brandId is provided, verify it's a child brand
    if (brandId && targetBrandId !== req.user.brand_id) {
      const targetBrand = await Brand.findOne({
        where: {
          id: targetBrandId,
          parent_brand: req.user.brand_id
        }
      });

      if (!targetBrand) {
        return res.status(404).json({ error: 'Sublabel not found or not accessible' });
      }
    }

    const payment = await LabelPayment.findOne({
      where: {
        id,
        brand_id: targetBrandId
      },
      include: [
        {
          model: LabelPaymentMethod,
          as: 'paymentMethod',
          required: false
        }
      ]
    });

    if (!payment) {
      return res.status(404).json({ error: 'Payment not found' });
    }

    res.json({ payment });
  } catch (error) {
    console.error('Get label payment by ID error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const updateLabelPaymentStatus = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { brandId, id } = req.params;
    const { status, sendNotification } = req.body;
    const targetBrandId = parseInt(brandId as string, 10);

    const validStatuses = ['succeeded', 'failed'];
    if (!status || !validStatuses.includes(status as string)) {
      return res.status(400).json({ error: 'Status must be succeeded or failed' });
    }

    // Verify the brand is accessible (own brand or child brand)
    if (targetBrandId !== req.user.brand_id) {
      const targetBrand = await Brand.findOne({
        where: { id: targetBrandId, parent_brand: req.user.brand_id }
      });
      if (!targetBrand) {
        return res.status(404).json({ error: 'Sublabel not found or not accessible' });
      }
    }

    const payment = await LabelPayment.findOne({ where: { id, brand_id: targetBrandId } });

    if (!payment) {
      return res.status(404).json({ error: 'Payment not found' });
    }

    await payment.update({ status });

    if (status === 'succeeded' && sendNotification) {
      try {
        const reloadedPayment = await LabelPayment.findByPk(payment.id, {
          include: [
            { model: Brand, as: 'brand', include: [{ model: Brand, as: 'parentBrand' }] },
            { model: LabelPaymentMethod, as: 'paymentMethod', required: false }
          ]
        });
        if (reloadedPayment) {
          const paymentService = new PaymentService();
          await paymentService.notifyLabelPaymentStatus(reloadedPayment, 'succeeded');
        }
      } catch (notifyError) {
        console.error('Failed to send label payment notification:', notifyError);
      }
    }

    res.json({ payment });
  } catch (error) {
    console.error('Update label payment status error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getLabelPayoutSettings = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { brandId } = req.params;
    const targetBrandId = parseInt(brandId as string, 10);

    if (!targetBrandId || isNaN(targetBrandId)) {
      return res.status(400).json({ error: 'Valid brand ID is required' });
    }

    // Allow access if the user owns this brand or if it's their sublabel
    if (targetBrandId !== req.user.brand_id) {
      const targetBrand = await Brand.findOne({
        where: { id: targetBrandId, parent_brand: req.user.brand_id }
      });
      if (!targetBrand) {
        return res.status(404).json({ error: 'Brand not found or not accessible' });
      }
    }

    const brand = await Brand.findByPk(targetBrandId, {
      attributes: ['id', 'payout_schedule', 'payout_on_event_close', 'payout_threshold']
    });

    if (!brand) {
      return res.status(404).json({ error: 'Brand not found' });
    }

    res.json({
      payout_schedule: brand.payout_schedule ?? null,
      payout_on_event_close: brand.payout_on_event_close ?? false,
      payout_threshold: brand.payout_threshold ?? null,
    });
  } catch (error) {
    console.error('Get label payout settings error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const updateLabelPayoutSettings = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { brandId } = req.params;
    const targetBrandId = parseInt(brandId as string, 10);

    if (!targetBrandId || isNaN(targetBrandId)) {
      return res.status(400).json({ error: 'Valid brand ID is required' });
    }

    // Allow access if the user owns this brand or if it's their sublabel
    if (targetBrandId !== req.user.brand_id) {
      const targetBrand = await Brand.findOne({
        where: { id: targetBrandId, parent_brand: req.user.brand_id }
      });
      if (!targetBrand) {
        return res.status(404).json({ error: 'Brand not found or not accessible' });
      }
    }

    const { payout_schedule, payout_on_event_close, payout_threshold } = req.body;

    // Validate payout_schedule
    if (payout_schedule !== undefined && payout_schedule !== null && !VALID_PAYOUT_SCHEDULES.includes(payout_schedule)) {
      return res.status(400).json({ error: `payout_schedule must be one of: ${VALID_PAYOUT_SCHEDULES.join(', ')} or null` });
    }

    // Validate payout_threshold
    if (payout_threshold !== undefined && payout_threshold !== null) {
      const threshold = parseFloat(payout_threshold);
      if (isNaN(threshold) || threshold < 0) {
        return res.status(400).json({ error: 'payout_threshold must be a non-negative number or null' });
      }
    }

    const brand = await Brand.findByPk(targetBrandId);
    if (!brand) {
      return res.status(404).json({ error: 'Brand not found' });
    }

    const updateData: any = {};
    if (payout_schedule !== undefined) updateData.payout_schedule = payout_schedule;
    if (payout_on_event_close !== undefined) updateData.payout_on_event_close = !!payout_on_event_close;
    if (payout_threshold !== undefined) updateData.payout_threshold = payout_threshold !== null ? parseFloat(payout_threshold) : null;

    await brand.update(updateData);

    res.json({
      message: 'Payout settings updated successfully',
      payout_schedule: brand.payout_schedule ?? null,
      payout_on_event_close: brand.payout_on_event_close ?? false,
      payout_threshold: brand.payout_threshold ?? null,
    });
  } catch (error) {
    console.error('Update label payout settings error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const deleteLabelPaymentMethod = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { brandId, id } = req.params;
    const targetBrandId = parseInt(brandId as string, 10);

    // Allow access to own brand or child brands
    if (targetBrandId !== req.user.brand_id) {
      const targetBrand = await Brand.findOne({
        where: { id: targetBrandId, parent_brand: req.user.brand_id }
      });
      if (!targetBrand) {
        return res.status(404).json({ error: 'Brand not found or not accessible' });
      }
    }

    const paymentMethod = await LabelPaymentMethod.findOne({
      where: { id, brand_id: targetBrandId }
    });

    if (!paymentMethod) {
      return res.status(404).json({ error: 'Payment method not found' });
    }

    await paymentMethod.destroy();

    res.json({ message: 'Payment method deleted successfully' });
  } catch (error) {
    console.error('Delete label payment method error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

