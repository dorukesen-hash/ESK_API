const router = (module.exports = require('express').Router())
const AppError = require('../utils/appError')
const { generateInvoicePDF, generatePackingSlipPDF } = require('../controller/invoiceController');
const requireAuth = require('../middleware/requireAuth')
const requireOrderAccess = require('../middleware/requireOrderAccess')
const { pdfLimiter } = require('../middleware/rateLimiters')

// Generate invoice PDF and send to frontend
router.get('/pdf/:orderId', pdfLimiter, requireAuth, requireOrderAccess, async (req, res, next) => {
	try {
		const orderId = req.params.orderId;
		res.contentType('application/pdf')
		const pdfBuffer = await generateInvoicePDF(orderId);
		if (!pdfBuffer || pdfBuffer.length < 100) {
			console.error('PDF generation failed or buffer too small:', pdfBuffer);
			return res.status(500).send('PDF generation failed');
		}
		return res.status(200).send(pdfBuffer);
	} catch (err) {
		console.error('Error in PDF endpoint:', err);
		next(err);
	}
});

// Generate packing slip PDF (no prices - a pick/ship document, not a receipt)
router.get('/packing-slip/:orderId', pdfLimiter, requireAuth, requireOrderAccess, async (req, res, next) => {
	try {
		const orderId = req.params.orderId;
		res.contentType('application/pdf')
		const pdfBuffer = await generatePackingSlipPDF(orderId);
		if (!pdfBuffer || pdfBuffer.length < 100) {
			console.error('Packing slip generation failed or buffer too small:', pdfBuffer);
			return res.status(500).send('Packing slip generation failed');
		}
		return res.status(200).send(pdfBuffer);
	} catch (err) {
		console.error('Error in packing slip endpoint:', err);
		next(err);
	}
});