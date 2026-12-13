const models = require('../db/models')
const { CheckoutDraft, Order, OrderItem, Customer, Shipment, ShipmentStatus, OrderStatus, User, Cart, Invoice, Transaction, Variant, VariantImages, Image, Carrier, DiscountCode, DiscountCodeRedemption, OrderItemRefund, InvoiceLineItems } = models
const { Op, fn, col, where: whereFn } = require('sequelize')
const { createAndWhere } = require('./scopes');
const Billing = require('../db/models/billing');
const sendEmail = require('../utils/sendEmail');
const AppError = require('../utils/appError');
const { resolveVariantPrice, resolveOrderPricing, validateDiscountCode, computeDiscountAmount } = require('../utils/pricing');
const { logOrderChange } = require('./orderAuditController');
const { ensureCustomerForUser } = require('./customerController');
const { calculatePalletPacking } = require('../utils/palletPacking');
const { assertValidItems, verifyPaymentForOrder } = require('../utils/paymentVerification');
const { takeStock, releaseStock } = require('../utils/stock');
const { quotedCarrierName } = require('../utils/shippingQuotes');
const Stripe = require('stripe');
const stripe = Stripe(process.env.STRIPE_SECRET_KEY);
const XLSX = require('xlsx');

// Matches the real orderstatus table (verified live: id 1-6 are Pending,
// In Progress, Completed, On Hold, Cancelled, Refunded - same mapping
// getOrders' status filter above already relies on).
const REFUNDED_STATUS_ID = 6;
const CANCELLED_STATUS_ID = 5;

function generateCustomUniqueId() {
  const now = new Date();
  
  // Tarih bileşenlerini al
  const year = now.getFullYear().toString().slice(-2);    // "25" (2025'in son 2 hanesi)
  const month = (now.getMonth() + 1).toString().padStart(2, '0'); // "07" (Temmuz)
  const day = now.getDate().toString().padStart(2, '0');  // "10"
  
  // Zaman bileşenlerini al
  const hours = now.getHours().toString().padStart(2, '0');    // "14"
  const minutes = now.getMinutes().toString().padStart(2, '0'); // "41"
  const seconds = now.getSeconds().toString().padStart(2, '0'); // "55"
  const millis = now.getMilliseconds().toString().padStart(3, '0').slice(0, 2); // "01"
  
  // Tüm bileşenleri birleştir
  const uniqueId = year + month + day + hours + minutes + seconds + millis;
  
  return uniqueId; // Örnek çıktı: "250710144155"
}

// Server-side pallet packing for the Shipment row, using real pack_*
// dimensions/weight from the DB (never client-sent shipping.totalDeci/
// totalWeight, which nothing has ever actually computed correctly). Items
// with missing/invalid package dimensions don't block order creation -
// this is a record-keeping figure, not something checkout should ever
// fail on - they're just excluded and logged.
async function resolvePalletTotalsFromOrderItems(items) {
  const variantIds = [...new Set((items || []).map((i) => i.id))];
  const variants = await Variant.findAll({ where: { id: variantIds } });
  const variantById = new Map(variants.map((v) => [v.id, v]));

  const packItems = (items || [])
    .map((i) => {
      const variant = variantById.get(i.id);
      if (!variant) return null;
      return {
        sku: variant.title || String(variant.id),
        length: variant.pack_length,
        width: variant.pack_width,
        height: variant.pack_height,
        weight: variant.pack_weight,
        quantity: i.quantity,
      };
    })
    .filter(Boolean);

  try {
    const { totalWeight, totalDeci } = calculatePalletPacking(packItems);
    return { totalWeight, totalDeci };
  } catch (err) {
    console.error('Pallet packing calculation failed for order items:', err.message);
    return { totalWeight: 0, totalDeci: 0 };
  }
}

// Shared by getOrders (paginated) and exportOrdersExcel (unpaginated) so the
// two can never drift apart on what a given filter set actually matches.
const buildOrderWhereConditions = ({ id, searchType, searchValue, status, dateFrom, dateTo }) => {
  const whereConditions = [];

  if(status) {
    if ( status === "Pending") {
      whereConditions.push({ orderstatusId : 1 });
    } else if (status === "In Progress") {
      whereConditions.push({ orderstatusId : 2 });
    } else if (status === "Completed") {
      whereConditions.push({ orderstatusId : 3 });
    } else if (status === "On Hold") {
       whereConditions.push({ orderstatusId : 4 });
    } else if (status === "Cancelled") {
      whereConditions.push({ orderstatusId : 5 });
    } else if (status === "Refunded") {
      whereConditions.push({ orderstatusId : 6 });
    }
  }

  if (id) {
    whereConditions.push({ id });
  }

  if (searchValue?.length > 0) {
    const searchField =
      searchType === "recipientname"
        ? { name: { [Op.iLike]: `%${searchValue}%` } }
        : searchType === "ordernumber"
        ? { orderNumber: { [Op.iLike]: `%${searchValue}%` } }
        : searchType === "email"
        ? { email: { [Op.iLike]: `%${searchValue}%` } }
        : searchType === "phone"
        ? { phone: { [Op.iLike]: `%${searchValue}%` } }
        : {
            name: { [Op.iLike]: `%${searchValue}%` },
          };

    whereConditions.push(searchField);
  }

  if (dateFrom || dateTo) {
    const range = {};
    if (dateFrom) range[Op.gte] = new Date(dateFrom);
    if (dateTo) {
      // inclusive of the whole "to" day
      const end = new Date(dateTo);
      end.setHours(23, 59, 59, 999);
      range[Op.lte] = end;
    }
    whereConditions.push({ createdAt: range });
  }

  return whereConditions;
};

const getOrders = async (data) => {
  const {
    id,
    limit,
    page,
    sorting,
    searchType,
    searchValue,
    status,
    dateFrom,
    dateTo
  } = data;

  const limitx = parseInt(limit);
  const offset = parseInt(page) * limitx;

  const order = sorting?.length
    // sorting arrives over a query string when called from the admin list's
    // clickable headers, so x.desc is the literal string "true"/"false" -
    // a plain truthy check would treat "false" as true.
    ? sorting.map((x) => [x.id, (x.desc === true || x.desc === 'true') ? "DESC" : "ASC"])
    : [["createdAt", "DESC"]];

  const whereConditions = buildOrderWhereConditions({ id, searchType, searchValue, status, dateFrom, dateTo });

  const result = await Order.findAndCountAll({
    limit: limitx,
    offset,
    order,
    where: createAndWhere(whereConditions),
    distinct: true,
    attributes: [
      "id",
      "name",
      "orderNumber",
      "trackingNumber",
      "createdAt",
      "updatedAt",
      "closure",
      "firstline",
      "secondline",
      "email",
      "phone",
      "price",
      "city",
      "state",
      "zip",
      "extra_informations",
      "shipment_date",
      "shippingCharges",
      "user_note",
      "shipmentId",
      "invoiceId",
      "customer_id",
      "orderstatusId"
    ],
    include: [
      {
        model: OrderItem,
        attributes: [
          "id",
          "title",
          "code",
          "variant",
          "category",
          "price",
          "quantity",
          "note",
          "imgurl",
        ],
      },
      {
        model: Customer,
        attributes: ["id", "name", "surname"],
      },
      {
        model: OrderStatus,
        attributes: ["id", "name"],
      },
    ],
  });

  return result;
};

const STATUS_NAMES = { 1: 'Pending', 2: 'In Progress', 3: 'Completed', 4: 'On Hold', 5: 'Cancelled', 6: 'Refunded' };

// Same filters as getOrders (via the shared buildOrderWhereConditions), no
// pagination - exports everything currently matching what the admin has
// filtered the list to.
const exportOrdersExcel = async (filters) => {
  const whereConditions = buildOrderWhereConditions(filters || {});

  const orders = await Order.findAll({
    where: createAndWhere(whereConditions),
    order: [['createdAt', 'DESC']],
    attributes: ['id', 'orderNumber', 'name', 'email', 'phone', 'price', 'createdAt', 'orderstatusId', 'trackingNumber'],
  });

  const rows = orders.map(o => ({
    'Order No': o.orderNumber,
    'Recipient': o.name || '',
    'Email': o.email || '',
    'Phone': o.phone || '',
    'Status': STATUS_NAMES[o.orderstatusId] || '',
    'Amount': parseFloat(o.price) || 0,
    'Date': o.createdAt ? new Date(o.createdAt).toISOString().slice(0, 10) : '',
    'Tracking No': o.trackingNumber || '',
  }));

  const worksheet = XLSX.utils.json_to_sheet(rows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Orders');
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
};

// Refunded/remaining amounts are never stored - always asked of Stripe
// fresh, same as refundOrder itself does, to avoid the amount_refunded-
// lives-on-the-Charge-not-the-PaymentIntent trap. Only meaningful for a
// real Stripe-paid order; manual orders (no stripePaymentIntentId) have no
// refund mechanism here, so they're left alone.
const attachRefundTotals = async (order) => {
  if (!order || !order.stripePaymentIntentId) return order;
  try {
    const paymentIntent = await stripe.paymentIntents.retrieve(order.stripePaymentIntentId);
    const refunds = await stripe.refunds.list({ payment_intent: order.stripePaymentIntentId, limit: 100 });
    const refundedCents = refunds.data.reduce((sum, r) => sum + r.amount, 0);
    order.dataValues.amountRefunded = refundedCents / 100;
    order.dataValues.amountRemaining = (paymentIntent.amount - refundedCents) / 100;
  } catch (err) {
    console.error(`Failed to fetch refund totals for order ${order.id}:`, err.message);
  }
  return order;
};

const getSingleOrder = async (id) => {
   const order = await Order.findOne({
    where: { id: id},
    include: [
      {
        model: OrderItem,
        attributes: [
          "id",
          "title",
          "code",
          "variant",
          "category",
          "price",
          "quantity",
          "note",
          "imgurl",
        ],
        include: [{ model: OrderItemRefund, attributes: ["id", "quantity", "amount", "stripeRefundId", "createdAt"] }],
      },
      {
        model: Customer,
        attributes: [
          "id",
           "name",
           "surname",
           "email"
          ],
      },
      {
        model: Shipment,
        attributes: [
          "extra_informations",
          "totalPrice",
          "totalWeight",
          "totalDeci",
          "tracking",
        ],
        include: [{ model: Carrier, attributes: ["id", "name"] }],
      },
      {
        model: Billing,
      },
      {
        model: Transaction,
      },
      {
        model: OrderStatus,
      },
      {
        model: DiscountCode,
        attributes: ["id", "code", "type", "value"],
      },
      {
        model: Invoice,
        include: [{
          model: InvoiceLineItems,
        }],
      }
    ]
   })
   return attachRefundTotals(order)
}

const updateOrder = async (id, data) => {
 const { billingAddress, shippingAddress, adminNote} = data;

  // update or create billing address - billingAddress is optional, an order
  // may be edited (e.g. just the admin note) without touching billing at all
  if (billingAddress) {
    const { name, firstline, secondline, city, state, zip, phone, email } = billingAddress;

    if (billingAddress.id) {
      await Billing.update(billingAddress, { where: { id: billingAddress.id } });
    } else {
      const newBilling = await Billing.create({
        name, firstline, secondline, city, state, zip, phone, email
      });
      await Order.update({ billingId: newBilling.id }, { where: { id } });
    }
  }

 // Order update - shipping address
    await Order.update({...shippingAddress,extra_informations :{adminNote} }, { where: { id:id } });
}

// What a status change does to stock: cancelling puts the units back,
// re-opening a cancelled order takes them out again. A refunded order is
// left alone either way - staff restock by hand once the goods are back.
const stockMoveForStatusChange = (oldStatusId, newStatusId) => {
  if (oldStatusId === newStatusId) return null;
  if (oldStatusId === REFUNDED_STATUS_ID || newStatusId === REFUNDED_STATUS_ID) return null;
  if (newStatusId === CANCELLED_STATUS_ID) return 'release';
  if (oldStatusId === CANCELLED_STATUS_ID) return 'take';
  return null;
};

const updateOrderStatus = async (data, actorUserId) => {

  const order = await Order.findOne({where: { id: data.orderId}})

  const oldStatusId = order.orderstatusId;
  const newStatusId = parseInt(data.orderStatusId)

  // "Cancelled" means no money was ever taken (or it's already been given
  // back) - a paid, not-yet-refunded order can't jump straight to Cancelled,
  // or the order record would silently disagree with what Stripe actually
  // charged. Refund it first (full or partial via refundOrder).
  if (newStatusId === CANCELLED_STATUS_ID && order.isPaid && order.orderstatusId !== REFUNDED_STATUS_ID) {
    throw new AppError('This order is paid. Refund it before marking it Cancelled.', 400);
  }
  // Only refundOrder/refundOrderItem set "Refunded" - once the money is really back.
  if (newStatusId === REFUNDED_STATUS_ID && oldStatusId !== REFUNDED_STATUS_ID) {
    throw new AppError('"Refunded" cannot be set by hand. Use the refund action on the order.', 400);
  }

  order.orderstatusId = newStatusId

  const stockMove = stockMoveForStatusChange(oldStatusId, newStatusId);
  await Order.sequelize.transaction(async (transaction) => {
    await order.save({ transaction });
    if (!stockMove) return;
    const items = await OrderItem.findAll({ where: { orderId: order.id }, transaction });
    const lines = items.filter((item) => item.variant_id).map((item) => ({ variantId: item.variant_id, quantity: item.quantity }));
    await (stockMove === 'release' ? releaseStock : takeStock)(lines, transaction);
  });

  if (oldStatusId !== newStatusId) {
    await logOrderChange({
      orderId: order.id, actorUserId, action: 'status_change', field: 'orderstatusId', oldValue: oldStatusId, newValue: newStatusId,
    });
  }

 return order;

}

// Applies updateOrderStatus to many orders at once, never aborting the
// whole batch over one ineligible row (e.g. a paid order someone tried to
// mark Cancelled without refunding first) - reports it as skipped instead.
const bulkUpdateOrderStatus = async (orderIds, orderStatusId, actorUserId) => {
  const updated = [];
  const skipped = [];
  for (const orderId of orderIds || []) {
    try {
      await updateOrderStatus({ orderId, orderStatusId }, actorUserId);
      updated.push(orderId);
    } catch (error) {
      skipped.push({ id: orderId, reason: error.message || 'Update failed.' });
    }
  }
  return { updated, skipped };
};

const completeOrder = async (data, actorUserId) => {

  const order = await Order.findOne({where: { id: data.orderId}})

  // createOrder() always sets shipmentId at checkout time (a shipping-quote
  // Shipment, not a fulfillment one), so checking shipmentId here made this
  // a no-op for essentially every real order - only the status matters for
  // "has this order already been marked complete."
  if (order.orderstatusId === 3) {
      return;
  }
  if (order.orderstatusId === CANCELLED_STATUS_ID || order.orderstatusId === REFUNDED_STATUS_ID) {
    throw new AppError('A cancelled or refunded order cannot be completed.', 400);
  }

  // Update the SAME Shipment row createOrder() created at checkout time
  // (order.shipmentId is always set by then) instead of creating a second
  // one and repointing order.shipmentId at it - that used to silently
  // orphan the original row (with its real deci/weight/address quote data)
  // the moment an order was fulfilled.
  let shipment = order.shipmentId ? await Shipment.findByPk(order.shipmentId) : null;
  if (!shipment) {
    shipment = await Shipment.create({
           name: order.name || "",
           firstline: order.firstline || "",
           secondline: order.secondline || "",
           email: order.email || "",
           phone: order.phone || "",
           city: order.city || "",
           state: order.state || "",
           zip: order.zip,
    });
  }
  shipment.carrierId = data.carrierId;
  shipment.tracking = data.trackingNumber;
  shipment.userId = order.userId;
  if (data.shipmentstatusId != null) {
    shipment.shipmentstatusId = data.shipmentstatusId;
  }
  await shipment.save();

  const oldStatusId = order.orderstatusId;
  order.trackingNumber = data.trackingNumber;
  order.shipmentId = shipment.id;
  order.orderstatusId = 3;
  await order.save();

  await logOrderChange({
    orderId: order.id, actorUserId, action: 'status_change', field: 'orderstatusId', oldValue: oldStatusId, newValue: 3,
  });

}

// Refunds the order's most recent successful payment via Stripe, using the
// real PaymentIntent id recorded on the (correctly-linked, since Phase 0)
// Transaction row - not something an admin can fake by just picking
// "Refunded" from the status dropdown, which used to be all that action did.
// `amount` (dollars, optional) does a partial refund - a partial refund
// never flips the order to Refunded on its own, since the order isn't
// necessarily cancelled (e.g. refunding for one damaged item on an
// otherwise-fulfilled order). Only once Stripe's own cumulative
// amount_refunded reaches the full charged amount does status flip.
const refundOrder = async (orderId, actorUserId, amount) => {
  const order = await Order.findOne({ where: { id: orderId } });
  if (!order) throw new AppError('Order not found.', 404);
  if (!order.isPaid) throw new AppError('Order is not paid - nothing to refund.', 400);
  if (order.orderstatusId === REFUNDED_STATUS_ID) throw new AppError('Order has already been refunded.', 400);

  const transaction = await Transaction.findOne({ where: { orderId: order.id }, order: [['id', 'DESC']] });
  if (!transaction || !transaction.payment_id) {
    throw new AppError('No payment record found for this order - cannot refund.', 400);
  }

  const refundParams = { payment_intent: transaction.payment_id };
  const amountCents = amount != null ? Math.round(Number(amount) * 100) : null;
  if (amountCents != null) {
    if (!(amountCents > 0)) throw new AppError('Refund amount must be greater than zero.', 400);
    refundParams.amount = amountCents;
  }

  // Stripe's reason (e.g. more than is left to refund) is what the admin needs to see.
  const refund = await stripe.refunds.create(refundParams).catch((err) => { throw new AppError(err.message, 400); });

  // amount_refunded lives on the Charge, not the PaymentIntent - sum every
  // refund issued against this PaymentIntent instead of trusting a single
  // field that doesn't exist on this object.
  const paymentIntent = await stripe.paymentIntents.retrieve(transaction.payment_id);
  const refundsList = await stripe.refunds.list({ payment_intent: transaction.payment_id, limit: 100 });
  const totalRefundedCents = refundsList.data.reduce((sum, r) => sum + r.amount, 0);
  const isFullyRefunded = totalRefundedCents >= paymentIntent.amount;

  const oldStatusId = order.orderstatusId;
  if (isFullyRefunded) {
    order.orderstatusId = REFUNDED_STATUS_ID;
    await order.save();
  }

  await logOrderChange({
    orderId: order.id, actorUserId, action: 'refund', field: null, oldValue: transaction.payment_id,
    newValue: `${refund.id} ($${(refund.amount / 100).toFixed(2)})`,
  });
  if (isFullyRefunded) {
    await logOrderChange({
      orderId: order.id, actorUserId, action: 'status_change', field: 'orderstatusId', oldValue: oldStatusId, newValue: REFUNDED_STATUS_ID,
    });
  }

  return { order, refund, isFullyRefunded, amountRefunded: totalRefundedCents / 100, amountTotal: paymentIntent.amount / 100 };
};

// Refunds a specific quantity from one order item - never touches
// OrderItem.quantity/price (the original order record stays intact);
// "remaining quantity" is always item.quantity minus the sum of these
// rows, computed on read (see getSingleOrder's OrderItemRefund include).
// For a Stripe-paid order this also issues a real, proportional Stripe
// refund; for a manual order (no Transaction) there's nothing to call
// Stripe for, so only the internal record is created - the actual money
// movement (wire transfer, etc.) happens outside the system. This is
// distinct from updateOrderItems, which is for correcting a mistake
// (wrong price/quantity entered) and mutates the record directly.
//
// OrderItem.price is the line total before the order's discount code, so the
// refund is scaled by what was really paid for the goods. `itemsSubtotal` is
// the sum of every OrderItem.price on the order. The admin UI shows the same formula.
const itemRefundAmount = (item, qty, itemsSubtotal, discountAmount) => {
  if (!(item.quantity > 0)) return 0;
  const discount = Math.min(parseFloat(discountAmount) || 0, itemsSubtotal);
  const full = Number(item.price) / item.quantity * qty;
  const amount = itemsSubtotal > 0 ? full * (itemsSubtotal - discount) / itemsSubtotal : full;
  return Math.round(amount * 100) / 100;
};

const refundOrderItem = async (orderId, orderItemId, quantity, actorUserId) => {
  const order = await Order.findByPk(orderId);
  if (!order) throw new AppError('Order not found.', 404);
  if (!order.isPaid) throw new AppError('Order is not paid - nothing to refund.', 400);
  if (order.orderstatusId === REFUNDED_STATUS_ID) throw new AppError('Order has already been refunded.', 400);

  const item = await OrderItem.findOne({ where: { id: orderItemId, orderId } });
  if (!item) throw new AppError('Order item not found on this order.', 404);

  const qty = parseInt(quantity, 10);
  if (!(qty > 0)) throw new AppError('Refund quantity must be greater than zero.', 400);

  // The auto-generated FK attribute is "orderitemId" (lowercase "item"),
  // not "orderItemId" - it's derived from the target model's literal
  // db.define() name ('orderitem', no internal camelCase), same gotcha as
  // OrderItem's own "variant_id" association elsewhere in this file.
  const priorRefunds = await OrderItemRefund.findAll({ where: { orderitemId: orderItemId } });
  const alreadyRefunded = priorRefunds.reduce((sum, r) => sum + r.quantity, 0);
  const remaining = item.quantity - alreadyRefunded;
  if (qty > remaining) {
    throw new AppError(`Only ${remaining} unit(s) remain to be refunded on this item.`, 400);
  }

  const orderItems = await OrderItem.findAll({ where: { orderId } });
  const itemsSubtotal = orderItems.reduce((sum, i) => sum + Number(i.price), 0);
  const amount = itemRefundAmount(item, qty, itemsSubtotal, order.discountAmount);

  const transaction = await Transaction.findOne({ where: { orderId }, order: [['id', 'DESC']] });
  let stripeRefundId = null;
  if (transaction?.payment_id) {
    // The key makes a repeated click or retry return the same refund instead of paying twice.
    const refund = await stripe.refunds.create(
      { payment_intent: transaction.payment_id, amount: Math.round(amount * 100) },
      { idempotencyKey: `item-${orderItemId}-${alreadyRefunded}-${qty}` }
    ).catch((err) => { throw new AppError(err.message, 400); });
    stripeRefundId = refund.id;
  }

  await OrderItemRefund.create({ orderitemId: orderItemId, quantity: qty, amount, stripeRefundId, actorUserId });

  await logOrderChange({
    orderId, actorUserId, action: 'item_refund', field: item.title,
    oldValue: remaining, newValue: remaining - qty,
  });

  // Flip the order to Refunded once everything's actually back - Stripe's
  // own totals are the source of truth when there's a real payment (same
  // reasoning as attachRefundTotals/refundOrder); for a manual order,
  // compare the internal ledger against the stored order total instead.
  const oldStatusId = order.orderstatusId;
  let isFullyRefunded = false;
  if (transaction?.payment_id) {
    const paymentIntent = await stripe.paymentIntents.retrieve(transaction.payment_id);
    const refundsList = await stripe.refunds.list({ payment_intent: transaction.payment_id, limit: 100 });
    const totalRefundedCents = refundsList.data.reduce((sum, r) => sum + r.amount, 0);
    isFullyRefunded = totalRefundedCents >= paymentIntent.amount;
  } else {
    // order.price includes shipping, which item-level refunds can never add
    // up to, and each refund is discount-scaled and rounded on its own - so
    // "everything is back" is counted in units, not dollars. Shipping
    // reconciliation for a full-order refund stays a manual staff decision,
    // same as updateOrderItems already disclaims for Stripe.
    const allItems = await OrderItem.findAll({ where: { orderId }, include: [{ model: OrderItemRefund }] });
    isFullyRefunded = allItems.length > 0 && allItems.every(
      (i) => (i.order_item_refunds || []).reduce((s, r) => s + r.quantity, 0) >= i.quantity
    );
  }
  if (isFullyRefunded) {
    order.orderstatusId = REFUNDED_STATUS_ID;
    await order.save();
    await logOrderChange({
      orderId: order.id, actorUserId, action: 'status_change', field: 'orderstatusId', oldValue: oldStatusId, newValue: REFUNDED_STATUS_ID,
    });
  }

  return { item, quantity: qty, amount, remaining: remaining - qty, isFullyRefunded };
};

// Corrects an order's line items after the fact (wrong quantity, added/
// removed a product, etc.) - `items` is the admin's full desired list, not
// a delta. Recomputes and stores the new Order.price, but never touches
// Stripe: any balance owed or to give back is a manual staff decision
// (via refundOrder, now partial-capable, or handled outside the system).
//
// Stock follows the edit: per variant, only the difference between the old
// and the new quantity moves. Rows are { variant_id, quantity }.
const stockMovesForItemEdit = (beforeRows, afterRows) => {
  const change = new Map();
  const add = (rows, sign) => {
    for (const row of rows) {
      if (row.variant_id) change.set(row.variant_id, (change.get(row.variant_id) || 0) + sign * row.quantity);
    }
  };
  add(beforeRows, -1);
  add(afterRows, 1);
  const take = [];
  const release = [];
  for (const [variantId, diff] of change) {
    if (diff > 0) take.push({ variantId, quantity: diff });
    if (diff < 0) release.push({ variantId, quantity: -diff });
  }
  return { take, release };
};

const updateOrderItems = async (orderId, items, actorUserId) => {
  const order = await Order.findByPk(orderId);
  if (!order) throw new AppError('Order not found.', 404);
  if (!Array.isArray(items)) throw new AppError('items must be an array.', 400);

  const existing = await OrderItem.findAll({ where: { orderId } });
  const keepIds = new Set(items.filter(i => i.id).map(i => Number(i.id)));
  const before = existing.map((row) => ({ variant_id: row.variant_id, quantity: row.quantity }));
  // A cancelled order's units are already back on the shelf; a refunded one is restocked by hand.
  const movesStock = order.orderstatusId !== CANCELLED_STATUS_ID && order.orderstatusId !== REFUNDED_STATUS_ID;

  const survivors = [];
  const oldPrice = order.price;
  let newTotal;
  // Lines, stock and the order total change together or not at all.
  await Order.sequelize.transaction(async (transaction) => {
    for (const row of existing) {
      if (!keepIds.has(row.id)) {
        await row.destroy({ transaction }); // soft delete - OrderItem is paranoid: true
      }
    }

    for (const item of items) {
      const quantity = parseInt(item.quantity, 10) || 0;
      const price = parseFloat(item.price) || 0;
      if (item.id) {
        const row = existing.find(r => r.id === Number(item.id));
        if (!row) continue;
        row.quantity = quantity;
        row.price = price;
        if (item.title != null) row.title = item.title;
        await row.save({ transaction });
        survivors.push(row);
      } else {
        let variant = null;
        if (item.variantId) {
          variant = await Variant.findOne({ where: { id: item.variantId }, include: [{ model: VariantImages, include: [{ model: Image }] }] });
        }
        const imageUrl = variant?.variant_images?.length > 0 ? variant.variant_images[0]?.url : null;
        const created = await OrderItem.create({
          title: item.title || variant?.title || '',
          code: variant?.sku || item.code || '',
          price,
          quantity,
          orderId,
          imgurl: imageUrl,
          variant_id: item.variantId || null,
        }, { transaction });
        survivors.push(created);
      }
    }

    if (movesStock) {
      const { take, release } = stockMovesForItemEdit(before, survivors);
      await takeStock(take, transaction);
      await releaseStock(release, transaction);
    }

    const itemsTotal = survivors.reduce((sum, i) => sum + (parseFloat(i.price) || 0), 0);
    newTotal = Math.max(0, itemsTotal - (parseFloat(order.discountAmount) || 0)) + (parseFloat(order.shippingCharges) || 0);
    order.price = newTotal;
    await order.save({ transaction });
  });

  await logOrderChange({
    orderId: order.id, actorUserId, action: 'items_edit', field: 'price', oldValue: oldPrice, newValue: newTotal,
  });

  return { order, items: survivors };
};

// order.price is the full amount charged, shipping included - the email
// used to show it as the subtotal and then add shipping a second time.
const orderEmailTotals = (orderPrice, shippingPrice) => {
  const total = parseFloat(orderPrice) || 0;
  const shipping = parseFloat(shippingPrice) || 0;
  return {
    subtotal: (total - shipping).toFixed(2),
    shipping: shipping.toFixed(2),
    price: total.toFixed(2),
  };
};

// Shared by createOrder (right after placing) and resendOrderConfirmation
// (on-demand, e.g. "I never got my confirmation email") so the two can
// never drift into sending different-looking emails for the same order.
const sendOrderConfirmationEmail = async (order, orderItemsList, billingName, shippingTotalPrice) => {
  const itemsx = orderItemsList.map(item => ({
    title: item.title,
    code: item.code,
    price: item.price,
    quantity: item.quantity,
    imgurl: item.imgurl
  }));

  const totals = orderEmailTotals(order.price, shippingTotalPrice);
  await sendEmail({
    email: order.email,
    // The company gets every order confirmation too - nobody was told when
    // an order came in.
    bcc: process.env.ORDER_NOTIFY_EMAIL || "info@eskpackaging.com",
    subject: "ESK Packaging - Order Success",
    username: billingName || "Customer",
    orderNumber: order.orderNumber,
    items: itemsx,
    ...totals,
    message: "Your order has been placed.",
  });
};

const resendOrderConfirmation = async (orderId, actorUserId) => {
  const order = await Order.findByPk(orderId);
  if (!order) throw new AppError('Order not found.', 404);

  const items = await OrderItem.findAll({ where: { orderId } });
  const billing = order.billingId ? await Billing.findByPk(order.billingId) : null;
  const shipment = order.shipmentId ? await Shipment.findByPk(order.shipmentId) : null;

  try {
    await sendOrderConfirmationEmail(order, items, billing?.name, shipment?.totalPrice ?? order.shippingCharges);
    await logOrderChange({
      orderId: order.id, actorUserId, action: 'email_sent', field: 'resend', oldValue: null, newValue: order.email,
    });
  } catch (err) {
    await logOrderChange({
      orderId: order.id, actorUserId, action: 'email_failed', field: 'resend', oldValue: null, newValue: err.message,
    });
    throw err;
  }
  return { sent: true };
};

// Thrown as a plain Error (not AppError) with the same statusCode/
// isOperational/status shape AppError produces - controller/catalogNodeTree.js's
// validateDisplayFields does the same thing, for the same reason: this file
// has no AppError import today, and adding one for a single error site isn't
// worth it.
function normalizeGuestLookupEmail(email) {
  const normalized = (email ?? '').trim().toLowerCase()
  if (!normalized) {
    const error = new Error('Email is required.')
    error.statusCode = 400
    error.isOperational = true
    error.status = 'fail'
    throw error
  }
  return normalized
}

// Pulled out of lookupGuestOrders as its own pure function: this [Op.and]
// pairing is the one clause standing between this endpoint and full order
// enumeration (orderNumber alone finding a real order regardless of whose
// email it's paired with), so it gets its own test with no database
// involved - see orderController.test.js.
function buildGuestLookupWhere({ email, orderNumber }) {
  const normalizedEmail = normalizeGuestLookupEmail(email)

  // col('order.email'), not col('email') - the include chain below also
  // joins Billing, which has its own email column; an unqualified
  // reference is ambiguous the moment both tables are in the same query
  // (found by running this against the real DB, not by inspection).
  // Both are required: an email alone used to return every order placed
  // under it - name, address and phone included - to anyone who knew it.
  const normalizedOrderNumber = String(orderNumber ?? '').trim()
  if (!normalizedOrderNumber) {
    const error = new Error('Order number is required.')
    error.statusCode = 400
    error.status = 'fail'
    error.isOperational = true
    throw error
  }
  return {
    [Op.and]: [
      whereFn(fn('LOWER', col('order.email')), normalizedEmail),
      { orderNumber: normalizedOrderNumber },
    ],
  }
}

// A guest with more orders than this under one email is an extreme outlier
// for this storefront's scale. Capping bounds two things at once: how many
// rows a single anonymous request can pull back, and - since
// attachRefundTotals below makes two live Stripe calls per order - how many
// concurrent Stripe reads one request can trigger. Uncapped, a request for
// a real customer's email with a long order history could fire well over a
// hundred simultaneous Stripe calls, competing with live checkout traffic
// on Stripe's per-account rate limit.
const GUEST_LOOKUP_RESULT_LIMIT = 20;

// Guest order lookup: filters directly on Order.email (never on customerId/
// a session), so it never requires auth. Deliberately NOT a thin wrapper
// around getAccountOrders (accountController.js) despite the near-identical
// include list - that function's safety depends entirely on customerId
// coming from an authenticated session; conflating it with a path that takes
// its filter straight from an anonymous query string would make the
// authenticated path's safety depend on this one staying correct forever.
// orderNumber alone (no email) is never sufficient - see the plan's Global
// Constraints: orderNumber is a sequential integer, so a lookup keyed on it
// alone would let anyone enumerate every order ever placed.
const lookupGuestOrders = async ({ email, orderNumber }) => {
  const where = buildGuestLookupWhere({ email, orderNumber })

  const orders = await Order.findAll({
    where,
    order: [['createdAt', 'DESC']],
    limit: GUEST_LOOKUP_RESULT_LIMIT,
    // Explicit allowlist, unlike getAccountOrders' unrestricted Order -
    // that function's caller already owns the row (an authenticated
    // customer reading their own history); this one's caller is anonymous.
    // stripePaymentIntentId stays in the SELECT because attachRefundTotals
    // below needs it to look up refunds, but is stripped from the
    // response afterward - everything else here (admin notes in
    // extra_informations, customerId/userId, isPaid, description, etc.)
    // never needs to leave the database for this endpoint at all.
    attributes: ['id', 'orderNumber', 'uniqueId', 'createdAt', 'price', 'trackingNumber', 'stripePaymentIntentId'],
    include: [
      {
        model: OrderItem,
        attributes: [
          'id', 'title', 'code', 'variant', 'variant_id', 'category',
          'price', 'quantity', 'note', 'imgurl',
        ],
        include: [
          {
            model: OrderItemRefund,
            attributes: ['id', 'quantity', 'amount', 'stripeRefundId', 'createdAt'],
          },
        ],
      },
      {
        model: Shipment,
        attributes: [
          'id', 'name', 'firstline', 'secondline', 'city', 'state', 'zip',
          'tracking', 'extra_informations',
        ],
        include: [
          { model: Carrier, attributes: ['id', 'name'] },
          { model: ShipmentStatus, attributes: ['id', 'name'] },
        ],
      },
      { model: OrderStatus, attributes: ['id', 'name'] },
      {
        model: Billing,
        attributes: ['id', 'name', 'firstline', 'secondline', 'city', 'state', 'zip', 'phone'],
      },
    ],
  })

  const results = await Promise.all(orders.map((order) => attachRefundTotals(order)))
  results.forEach((order) => {
    delete order.dataValues.stripePaymentIntentId
  })
  return results
}

const fullName = (first, last) => [first, last].filter(Boolean).join(' ').trim();

// Arbitrary constant: serialises order-number allocation across concurrent
// checkouts for the length of the creating transaction.
const ORDER_NUMBER_LOCK_KEY = 7310001;

const orderResponse = (order) => ({
  id: order.id,
  orderNumber: order.orderNumber,
  message: 'Order created successfully!',
});

// Who an order belongs to: the logged-in shopper, else the account that
// already uses the billing email, else a new password-less guest account.
// Also returns that owner's Customer row (created on first order).
const resolveOrderOwner = async (userInfo, billing) => {
  let foundUser;
  if (userInfo) {
    foundUser = await User.findOne({ where: { id: userInfo.id } });
  }
  if (!foundUser) {
    foundUser = await User.findOne({ where: { email: billing.email } });
    if (!foundUser) {
      try {
        foundUser = await User.create({
          name: billing.firstname,
          surname: billing.lastname,
          password: "",
          email: billing.email,
          isActive: true,
        });
      } catch (err) {
        // Two requests for the same new guest can arrive at once.
        if (err.name !== 'SequelizeUniqueConstraintError') throw err;
        foundUser = await User.findOne({ where: { email: billing.email } });
      }
    }
  }

  // Account pricing (special prices, blanket discount, first-order code)
  // only applies to a shopper who is actually logged in. A guest checkout
  // that merely types a registered customer's email must not be priced as
  // that customer.
  const pricingUser = userInfo ? foundUser : null;

  let myCustomer = await Customer.findOne({ where: { userId: foundUser.id } });
  if (!myCustomer) {
    myCustomer = await Customer.findOne({ where: { email: billing.email } });
  }
  if (!myCustomer) {
    myCustomer = await Customer.create({
      name: fullName(billing.firstname, billing.lastname),
      email: billing.email || "",
      phone: billing.phone || "",
      userId: foundUser.id
    });
  }

  return { foundUser, myCustomer, pricingUser };
};

// Next sequential order number (starting from 100001). Call inside a
// transaction that holds ORDER_NUMBER_LOCK_KEY. Reads the highest number in
// use rather than the newest row: checkouts awaiting payment have no number
// yet, and deleted orders must not free theirs up.
const allocateOrderNumber = async (transaction) => {
  const [rows] = await Order.sequelize.query(
    `SELECT MAX(CAST(order_number AS BIGINT)) AS last FROM "order" WHERE order_number ~ '^[0-9]+$'`,
    { transaction }
  );
  const last = Number(rows[0]?.last);
  return String(Number.isFinite(last) && last >= 100001 ? last + 1 : 100001);
};

const createOrder = async (data) => {
  const { userInfo, order } = data;
  const { billing, items, recipient, shipping, paymentIntent } = order || {};

  if (!paymentIntent?.id) {
    throw new AppError('Missing payment confirmation.', 400);
  }
  if (!billing || !recipient) {
    throw new AppError('Missing billing or shipping details.', 400);
  }
  assertValidItems(items);

  // Retried submit (the browser lost our first response, or the shopper
  // pressed "Place Order" again): the payment already has its order.
  const existing = await Order.findOne({ where: { stripePaymentIntentId: paymentIntent.id } });
  if (existing) return orderResponse(existing);

  // Never trust the id/amount pair the browser sends - ask Stripe what was
  // actually paid.
  let stripeIntent;
  try {
    stripeIntent = await stripe.paymentIntents.retrieve(paymentIntent.id);
  } catch (err) {
    throw new AppError('Invalid payment confirmation.', 400);
  }

  const { foundUser, myCustomer, pricingUser } = await resolveOrderOwner(userInfo, billing);

  // Server-side source of truth for item prices and discounts.
  const { subtotal, appliedDiscountCode, discountAmount } = await resolveOrderPricing({
    items,
    user: pricingUser,
    discountCode: order.discountCode,
    models,
  });

  const { amount, shippingPrice, isPaid: paymentSucceeded } = verifyPaymentForOrder({
    paymentIntent: stripeIntent,
    items,
    subtotal,
    fallbackShippingPrice: shipping?.price,
  });

  // Resolve everything that needs its own queries before opening the
  // transaction, so the transaction itself stays short.
  // The payment is already taken, so an unquoted carrier name is replaced, not refused.
  const carrierName = await quotedCarrierName(items, null, shipping?.carrier, shippingPrice);
  const [carr] = await Carrier.findOrCreate({ where: { name: carrierName } });
  const { totalWeight, totalDeci } = await resolvePalletTotalsFromOrderItems(items);

  const lineDrafts = [];
  const priceMismatches = [];
  for (const element of items) {
    const variantId = element.id ?? element.variantId;
    const variant = await Variant.findOne({ where: { id: variantId }, include: [{ model: VariantImages, include: [{ model: Image }] }] });
    if (!variant) throw new AppError(`Variant ${variantId} not found.`, 400);
    const imageUrl = variant.variant_images && variant.variant_images.length > 0 ? variant.variant_images[0]?.url : null;

    // Server-side source of truth - never trust the price the FE sent.
    const resolvedUnitPrice = await resolveVariantPrice(variant, element.quantity, pricingUser);
    const resolvedTotal = resolvedUnitPrice != null ? resolvedUnitPrice * element.quantity : null;
    if (resolvedTotal == null) throw new AppError(`Variant ${variantId} has no price.`, 400);

    if (element.price != null && Number(resolvedTotal).toFixed(2) !== Number(element.price).toFixed(2)) {
      priceMismatches.push({ variantId: variant.id, clientPrice: element.price, serverPrice: resolvedTotal });
    }

    lineDrafts.push({
      title: variant.title,
      code: variant.sku,
      price: resolvedTotal,
      quantity: element.quantity,
      imgurl: imageUrl,
      variant_id: variant.id,
    });
  }

  // Billing, shipment, order, lines and discount redemption are written
  // together or not at all - a failure half-way used to leave orphan rows.
  let newOrder;
  try {
    newOrder = await Order.sequelize.transaction(async (transaction) => {
      await Order.sequelize.query('SELECT pg_advisory_xact_lock(:key)', {
        replacements: { key: ORDER_NUMBER_LOCK_KEY },
        transaction,
      });

      const newBilling = await Billing.create({
        name: fullName(billing.firstname, billing.lastname),
        firstline: billing.firstline || "",
        secondline: billing.secondline || "",
        phone: billing.phone || "",
        city: billing.city || "",
        state: billing.state || "",
        zip: billing.zip || "",
        extra_informations: { email: billing.email || "" }
      }, { transaction });

      const newShipping = await Shipment.create({
        name: recipient.name || "",
        address: recipient.address || "",
        firstline: recipient.firstline || "",
        secondline: recipient.secondline || "",
        email: recipient.email || "",
        phone: recipient.phone || "",
        city: recipient.city || "",
        state: recipient.state || "",
        zip: recipient.zip || "",
        totalDeci,
        totalWeight,
        totalPrice: shippingPrice,
        carrierId: carr.id,
        userId: foundUser.id
      }, { transaction });

      const nextOrderNumber = await allocateOrderNumber(transaction);

      const created = await Order.create({
        name: recipient.name || "",
        address: recipient.address || "",
        firstline: recipient.firstline || "",
        secondline: recipient.secondline || "",
        email: recipient.email || "",
        phone: recipient.phone || "",
        city: recipient.city || "",
        state: recipient.state || "",
        zip: recipient.zip || "",
        shippingCharges: shippingPrice,
        shipmentId: newShipping.id,
        billingId: newBilling.id,
        // What Stripe says was charged - not a number from the request body.
        price: amount,
        // Flipped by confirmOrderPayment (below, or the Stripe webhook).
        isPaid: false,
        stripePaymentIntentId: stripeIntent.id,
        discountCodeId: appliedDiscountCode ? appliedDiscountCode.id : null,
        discountAmount: appliedDiscountCode ? discountAmount : null,
        closure: "open",
        userId: foundUser.id,
        orderstatusId: 1,
        customerId: myCustomer.id,
        uniqueId: generateCustomUniqueId(),
        orderNumber: nextOrderNumber,
      }, { transaction });

      await OrderItem.bulkCreate(
        lineDrafts.map((line) => ({ ...line, orderId: created.id })),
        { transaction }
      );
      await takeStock(lineDrafts.map((line) => ({ variantId: line.variant_id, quantity: line.quantity })), transaction);

      if (appliedDiscountCode) {
        await DiscountCode.increment('timesUsed', { by: 1, where: { id: appliedDiscountCode.id }, transaction });
        await DiscountCodeRedemption.create({
          discountCodeId: appliedDiscountCode.id,
          userId: foundUser.id,
          orderId: created.id,
        }, { transaction });
      }

      return created;
    });
  } catch (err) {
    // Two submits for the same payment raced past the check at the top; the
    // unique index on stripePaymentIntentId let exactly one of them through.
    if (err.name === 'SequelizeUniqueConstraintError') {
      const winner = await Order.findOne({ where: { stripePaymentIntentId: stripeIntent.id } });
      if (winner) return orderResponse(winner);
    }
    throw err;
  }

  for (const mismatch of priceMismatches) {
    console.warn(
      `Order price mismatch: variant ${mismatch.variantId}, user ${pricingUser?.id ?? 'guest'} - client sent ${mismatch.clientPrice}, server resolved ${mismatch.serverPrice}`
    );
    await logOrderChange({
      orderId: newOrder.id, actorUserId: null, action: 'price_mismatch', field: `variant_${mismatch.variantId}`,
      oldValue: mismatch.clientPrice, newValue: mismatch.serverPrice,
    }).catch((err) => console.error('Failed to log price mismatch', err.message));
  }

  // The webhook for this payment has usually fired already (it is sent the
  // moment the card is confirmed, before the browser calls us) and found no
  // order to mark. Stripe has just told us the payment succeeded, so mark
  // it here; the webhook stays as the path for payments that settle later.
  if (paymentSucceeded) {
    try {
      await confirmOrderPayment(stripeIntent);
    } catch (err) {
      console.error('Failed to confirm payment for order', newOrder.id, err);
    }
  }

  // Empty the shopper's persistent cart now that the order is placed - not
  // critical enough to fail the whole order over if it doesn't work.
  try {
    const cartId = foundUser.cartId || (await User.findByPk(foundUser.id)).cartId;
    if (cartId) {
      await Cart.update({ productArray: [] }, { where: { id: cartId } });
    }
  } catch (err) {
    console.error('Failed to clear cart for user', foundUser && foundUser.id, err);
  }

  await CheckoutDraft.destroy({ where: { paymentIntentId: stripeIntent.id } }).catch(() => {});

  return orderResponse(newOrder);
};

// Webhook fallback: the payment succeeded but no order was ever posted for
// it. Builds the order from what the shopper had entered at checkout.
const createOrderFromDraft = async (paymentIntentId) => {
  const existing = await Order.findOne({ where: { stripePaymentIntentId: paymentIntentId } });
  if (existing) return existing;

  const draft = await CheckoutDraft.findOne({ where: { paymentIntentId } });
  if (!draft) return null;

  const created = await createOrder({
    userInfo: draft.userId ? { id: draft.userId } : null,
    order: { ...draft.payload, paymentIntent: { id: paymentIntentId } },
  });
  console.warn(`Order ${created.orderNumber} created from checkout draft for PaymentIntent ${paymentIntentId}`);
  await logOrderChange({
    orderId: created.id, actorUserId: null, action: 'created_from_draft', field: 'payment_intent', oldValue: null, newValue: paymentIntentId,
  }).catch(() => {});
  return created;
};

const createManualOrder = async (data, actorUserId) => {
  const { customerId, newCustomer, recipient, billing, shipping, items, isPaid, paymentNote } = data;

  if (!Array.isArray(items) || items.length === 0) {
    throw new AppError('At least one item is required.', 400);
  }
  if (items.some((item) => parseFloat(item.price) < 0)) {
    throw new AppError('Item price cannot be negative.', 400);
  }

  let myCustomer;
  let foundUser = null;
  if (customerId) {
    myCustomer = await Customer.findByPk(customerId);
    if (!myCustomer) throw new AppError('Customer not found.', 404);
    if (myCustomer.userId) foundUser = await User.findByPk(myCustomer.userId);
  } else if (newCustomer?.email) {
    foundUser = await User.findOne({ where: { email: newCustomer.email } });
    if (!foundUser) {
      foundUser = await User.create({
        name: newCustomer.name || '',
        surname: newCustomer.surname || '',
        email: newCustomer.email,
        phone: newCustomer.phone || '',
        password: '',
        isActive: true,
      });
    }
    myCustomer = await ensureCustomerForUser(foundUser);
  } else {
    throw new AppError('A customer must be selected, or a new customer name/email provided.', 400);
  }

  const newBilling = await Billing.create({
    name: billing?.firstname || myCustomer.name || '',
    firstline: billing?.firstline || '',
    secondline: billing?.secondline || '',
    phone: billing?.phone || myCustomer.phone || '',
    city: billing?.city || '',
    state: billing?.state || '',
    zip: billing?.zip || '',
    extra_informations: { email: billing?.email || myCustomer.email || '' },
  });

  const [carr] = await Carrier.findOrCreate({ where: { name: shipping?.carrier || '' } });

  const { totalWeight, totalDeci } = await resolvePalletTotalsFromOrderItems(
    items.map((it) => ({ id: it.variantId, quantity: it.quantity }))
  );

  const newShipping = await Shipment.create({
    name: recipient?.name || myCustomer.name || '',
    firstline: recipient?.firstline || '',
    secondline: recipient?.secondline || '',
    email: recipient?.email || myCustomer.email || '',
    phone: recipient?.phone || '',
    city: recipient?.city || '',
    state: recipient?.state || '',
    zip: recipient?.zip || '',
    totalDeci,
    totalWeight,
    totalPrice: shipping?.price || 0,
    carrierId: carr.id,
    userId: foundUser?.id || null,
  });

  const nextOrderNumber = await allocateOrderNumber();

  let itemsTotal = 0;
  const itemRows = [];
  for (const item of items) {
    const quantity = parseInt(item.quantity, 10) || 1;
    const price = parseFloat(item.price) || 0;
    let variant = null;
    if (item.variantId) {
      variant = await Variant.findOne({ where: { id: item.variantId }, include: [{ model: VariantImages, include: [{ model: Image }] }] });
    }
    const imageUrl = variant?.variant_images?.length > 0 ? variant.variant_images[0]?.url : null;
    itemRows.push({
      title: item.title || variant?.title || '',
      code: variant?.sku || item.code || '',
      price,
      quantity,
      imgurl: imageUrl,
      variant_id: item.variantId || null,
    });
    itemsTotal += price;
  }
  const shippingPrice = parseFloat(shipping?.price) || 0;

  // Admin-applied discount code - reuses the exact same validation/amount
  // logic real checkout uses (utils/pricing.js), just triggered manually
  // instead of automatically. No "vs. the customer's blanket discount,
  // whichever is bigger" comparison here (unlike resolveOrderPricing) -
  // item prices are already admin-entered directly, so that comparison
  // doesn't apply.
  let appliedDiscountCode = null;
  let discountAmount = 0;
  if (data.discountCode) {
    appliedDiscountCode = await validateDiscountCode(data.discountCode, { subtotal: itemsTotal, user: foundUser, models });
    discountAmount = computeDiscountAmount(appliedDiscountCode, itemsTotal);
  }
  const totalPrice = itemsTotal - discountAmount + shippingPrice;

  const newOrder = await Order.create({
    name: recipient?.name || myCustomer.name || '',
    firstline: recipient?.firstline || '',
    secondline: recipient?.secondline || '',
    email: recipient?.email || myCustomer.email || '',
    phone: recipient?.phone || '',
    city: recipient?.city || '',
    state: recipient?.state || '',
    zip: recipient?.zip || '',
    shippingCharges: shippingPrice,
    shipmentId: newShipping.id,
    billingId: newBilling.id,
    price: totalPrice,
    isPaid: Boolean(isPaid),
    stripePaymentIntentId: null,
    closure: 'open',
    userId: foundUser?.id || null,
    orderstatusId: 1,
    customerId: myCustomer.id,
    uniqueId: generateCustomUniqueId(),
    orderNumber: nextOrderNumber,
    extra_informations: paymentNote ? { adminNote: paymentNote } : null,
    discountCodeId: appliedDiscountCode ? appliedDiscountCode.id : null,
    discountAmount: appliedDiscountCode ? discountAmount : null,
  });

  if (appliedDiscountCode) {
    await DiscountCode.increment('timesUsed', { by: 1, where: { id: appliedDiscountCode.id } });
    await DiscountCodeRedemption.create({
      discountCodeId: appliedDiscountCode.id,
      userId: foundUser?.id || null,
      orderId: newOrder.id,
    });
  }

  const orderItems = [];
  for (const row of itemRows) {
    orderItems.push(await OrderItem.create({ ...row, orderId: newOrder.id }));
  }
  await takeStock(itemRows.filter((row) => row.variant_id).map((row) => ({ variantId: row.variant_id, quantity: row.quantity })));

  // confirmOrderPayment (the Stripe webhook) is the only other place an
  // Invoice gets created - manual orders never go through it, so a paid
  // manual order used to get no Invoice at all even though it's a real,
  // completed sale just as much as a card order.
  if (isPaid) {
    const now = new Date().toISOString();
    const invoice = await Invoice.create({
      userId: newOrder.userId,
      documentNumber: `INV-${newOrder.orderNumber}`,
      issueDate: now,
      paymentDate: now,
      grandTotal: newOrder.price,
      grandTotalInclVat: newOrder.price,
      paymentTotal: newOrder.price,
      paymentType: 'manual',
      paymentPlatform: 'manual',
      description: `Invoice for Order #${newOrder.orderNumber}`,
    });
    newOrder.invoiceId = invoice.id;
    await newOrder.save();

    // The freight the admin entered is what the order total includes - the
    // invoice must not restate it from a rule of its own.
    const freightAmount = Number(newOrder.shippingCharges) || 0;

    for (const item of orderItems) {
      await InvoiceLineItems.create({
        invoiceId: invoice.id,
        product_name: item.title,
        quantity: item.quantity,
        unit_price: item.quantity > 0 ? Number(item.price) / item.quantity : 0,
        total_price: item.price,
        created_at: new Date(),
      });
    }

    // Add freight/shipping as a separate invoice line item
    await InvoiceLineItems.create({
      invoiceId: invoice.id,
      product_name: 'Freight',
      quantity: 1,
      unit_price: freightAmount,
      total_price: freightAmount,
      created_at: new Date(),
    });

    // Mirrors createOrder's automatic confirmation email - a paid manual
    // order is a completed sale just as much as a card order, and the
    // customer should hear about it the same way.
    try {
      await sendOrderConfirmationEmail(newOrder, orderItems, newBilling.name, newShipping.totalPrice);
      await logOrderChange({
        orderId: newOrder.id, actorUserId: null, action: 'email_sent', field: 'initial', oldValue: null, newValue: newOrder.email,
      });
    } catch (err) {
      console.error('Failed to send order confirmation email for manual order', newOrder.id, err);
      await logOrderChange({
        orderId: newOrder.id, actorUserId: null, action: 'email_failed', field: 'initial', oldValue: null, newValue: err.message,
      });
    }
  }

  await logOrderChange({
    orderId: newOrder.id, actorUserId, action: 'manual_create', field: null, oldValue: null,
    newValue: `Manual order, isPaid=${Boolean(isPaid)}${paymentNote ? `, note: ${paymentNote}` : ''}`,
  });

  return newOrder;
};

// Marks an order created by POST /checkout/sessions and not yet paid. Such
// rows are hidden from every listing by Order's default scope.
const PENDING_PAYMENT = 'pending_payment';

// Turns a paid checkout into a real order: owner, order number, and the
// Billing/Shipment rows (kept on the order row until now, so abandoned
// checkouts never show up in the shipments or customers lists).
const finalizePendingCheckout = async (order, owner, checkout, transaction) => {
  await Order.sequelize.query('SELECT pg_advisory_xact_lock(:key)', {
    replacements: { key: ORDER_NUMBER_LOCK_KEY },
    transaction,
  });
  const { billing, carrierId, totalDeci, totalWeight } = checkout;

  const newBilling = await Billing.create({
    name: fullName(billing.firstname, billing.lastname),
    firstline: billing.firstline || "",
    secondline: billing.secondline || "",
    phone: billing.phone || "",
    city: billing.city || "",
    state: billing.state || "",
    zip: billing.zip || "",
    extra_informations: { email: billing.email || "" }
  }, { transaction });

  const newShipping = await Shipment.create({
    name: order.name, address: order.address, firstline: order.firstline, secondline: order.secondline,
    email: order.email, phone: order.phone, city: order.city, state: order.state, zip: order.zip,
    totalDeci, totalWeight,
    totalPrice: order.shippingCharges,
    carrierId,
    userId: owner.foundUser.id
  }, { transaction });

  order.orderNumber = await allocateOrderNumber(transaction);
  order.userId = owner.foundUser.id;
  order.customerId = owner.myCustomer.id;
  order.billingId = newBilling.id;
  order.shipmentId = newShipping.id;
  order.closure = 'open';
  order.extra_informations = null;

  await DiscountCodeRedemption.update(
    { userId: owner.foundUser.id },
    { where: { orderId: order.id }, transaction }
  );
};

// The one place an Order gets marked paid, and the one place a real
// Transaction/Invoice row gets created. Called from the Stripe webhook
// (payment_intent.succeeded) and from createOrder when Stripe reports the
// intent as already succeeded. Idempotent and safe to run concurrently: the
// order row is locked for the duration, and everything is written in one
// transaction so a failure can't leave a paid order without its invoice.
const confirmOrderPayment = async (stripePaymentIntent) => {
  // A checkout awaiting payment (see checkoutController) has no owner yet:
  // guest accounts are only created for checkouts that were actually paid.
  // Resolved before the transaction - it may create rows of its own.
  const pending = await Order.unscoped().findOne({
    where: { stripePaymentIntentId: stripePaymentIntent.id, closure: PENDING_PAYMENT },
  });
  const pendingCheckout = pending?.extra_informations?.checkout || null;
  const owner = pendingCheckout
    ? await resolveOrderOwner(pending.userId ? { id: pending.userId } : null, pendingCheckout.billing)
    : null;

  const result = await Order.sequelize.transaction(async (transaction) => {
    const order = await Order.unscoped().findOne({
      where: { stripePaymentIntentId: stripePaymentIntent.id },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!order) {
      console.warn(`Webhook: no order found for PaymentIntent ${stripePaymentIntent.id}`);
      return { status: 'no_order' };
    }
    if (order.isPaid) {
      return { status: 'already_paid' }; // duplicate webhook delivery
    }

    // The order total was taken from Stripe when the order was created; if
    // the intent now reports something else, a human needs to look at it.
    const expectedCents = Math.round(Number(order.price) * 100);
    const paidCents = Number(stripePaymentIntent.amount) || 0;
    if (paidCents !== expectedCents) {
      return { status: 'amount_mismatch', order, expectedCents, paidCents };
    }

    order.isPaid = true;

    if (order.closure === PENDING_PAYMENT && owner && pendingCheckout) {
      await finalizePendingCheckout(order, owner, pendingCheckout, transaction);
    }

    await Transaction.create({
      payment_id: stripePaymentIntent.id,
      customer_id: order.customerId != null ? String(order.customerId) : null,
      amount: paidCents / 100,
      currency: stripePaymentIntent.currency || '',
      status: stripePaymentIntent.status || '',
      payment_method: stripePaymentIntent.payment_method || '',
      orderId: order.id,
    }, { transaction });

    const now = new Date().toISOString();
    const invoice = await Invoice.create({
      userId: order.userId,
      documentNumber: `INV-${order.orderNumber}`,
      issueDate: now,
      paymentDate: now,
      grandTotal: order.price,
      grandTotalInclVat: order.price,
      paymentTotal: order.price,
      paymentType: 'card',
      paymentPlatform: 'stripe',
      description: `Invoice for Order #${order.orderNumber}`,
    }, { transaction });
    order.invoiceId = invoice.id;
    await order.save({ transaction });

    const orderItems = await OrderItem.findAll({ where: { orderId: order.id }, transaction });

    // What was actually charged for shipping (already 0 when it shipped
    // free) - the invoice must never restate it from a rule of its own.
    const freightAmount = Number(order.shippingCharges) || 0;

    await InvoiceLineItems.bulkCreate([
      ...orderItems.map((item) => ({
        invoiceId: invoice.id,
        product_name: item.title,
        quantity: item.quantity,
        unit_price: item.quantity > 0 ? Number(item.price) / item.quantity : 0,
        total_price: item.price,
        created_at: new Date(),
      })),
      {
        invoiceId: invoice.id,
        product_name: 'Freight',
        quantity: 1,
        unit_price: freightAmount,
        total_price: freightAmount,
        created_at: new Date(),
      },
    ], { transaction });

    return { status: 'paid', order, orderItems };
  });

  if (result.status === 'amount_mismatch') {
    console.error(
      `Payment amount mismatch for order ${result.order.id}: expected ${result.expectedCents}, Stripe reports ${result.paidCents}`
    );
    await logOrderChange({
      orderId: result.order.id, actorUserId: null, action: 'payment_amount_mismatch', field: 'price',
      oldValue: result.expectedCents / 100, newValue: result.paidCents / 100,
    }).catch((err) => console.error('Failed to log payment mismatch', err.message));
    return result.status;
  }

  // Confirmation email goes out only once the payment is real - it used to
  // be sent on order creation, before anything had been verified.
  if (result.status === 'paid') {
    const { order, orderItems } = result;
    try {
      const billing = order.billingId ? await Billing.findByPk(order.billingId) : null;
      await sendOrderConfirmationEmail(order, orderItems, billing?.name, order.shippingCharges);
      await logOrderChange({
        orderId: order.id, actorUserId: null, action: 'email_sent', field: 'initial', oldValue: null, newValue: order.email,
      });
    } catch (err) {
      console.error('Failed to send order confirmation email for order', order.id, err.message);
      await logOrderChange({
        orderId: order.id, actorUserId: null, action: 'email_failed', field: 'initial', oldValue: null, newValue: err.message,
      }).catch(() => {});
    }
  }

  return result.status;
};

module.exports = {
    getOrders,
    createOrder,
    createManualOrder,
    confirmOrderPayment,
    createOrderFromDraft,
    PENDING_PAYMENT,
    resolvePalletTotalsFromOrderItems,
    stockMoveForStatusChange,
    stockMovesForItemEdit,
    itemRefundAmount,
    generateCustomUniqueId,
    getSingleOrder,
    updateOrder,
    updateOrderItems,
    updateOrderStatus,
    bulkUpdateOrderStatus,
    completeOrder,
    refundOrder,
    refundOrderItem,
    resendOrderConfirmation,
    exportOrdersExcel,
    attachRefundTotals,
    normalizeGuestLookupEmail,
    buildGuestLookupWhere,
    orderEmailTotals,
    lookupGuestOrders,
}