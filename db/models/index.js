const Carrier = require('./carrier')
const CarrierPrice = require('./carrierPrice')
const Category = require('./category')
const Subcategory = require('./subCategory')
const Cookie = require('./cookie')
const Cart = require('./cart')
const Customer = require('./customer')
const Deci = require('./deci')
const Invoice = require('./invoice')
const Order = require('./order')
const OrderItem = require('./orderItem')
const OrderItemStatus = require('./orderItemStatus')
const OrderStatus = require('./orderStatus')
const Product = require('./product')
const Shipment = require('./shipment')
const ShipmentStatus = require('./shipmentStatus')
const Transaction = require('./transaction')
const User = require('./user')
const Variant = require('./variant')
const VariantImages = require('./variantImages')
const ProductImages = require('./productImages')
const SubcategoryImages = require('./subcategoryImages')
const Image = require('./image')
const Price = require('./price')
const Spesification = require('./spesification')
const SpesificationImages = require('./spesificationImage')
const Dimensions = require('./dimensions')
const PackageInfo = require('./packageInfo')
const PalletInfo = require('./palletInfo')
const SpecialPrices = require('./specialPrices')
const ShippingProfiles = require('./shippingProfiles')
const Description = require('./description')
const Billing = require('./billing')
const Featured = require('./featured')
const Claim = require('./claim')
const VariantAuditLog = require('./variantAuditLog')
const DiscountCode = require('./discountCode')
const DiscountCodeRedemption = require('./discountCodeRedemption')
const ShippingQuote = require('./shippingQuote')
const CheckoutDraft = require('./checkoutDraft')
const ShipFromAddress = require('./shipFromAddress')
const PricingAuditLog = require('./pricingAuditLog')
const OrderAuditLog = require('./orderAuditLog')
const OrderItemRefund = require('./orderItemRefund')
const InvoiceLineItems = require('./invoiceLineItems')
const CatalogNode = require('./catalogNode')
const CatalogNodeImages = require('./catalogNodeImages')


User.hasMany(Category);
Category.belongsTo(User);

Category.hasMany(Subcategory);
Subcategory.belongsTo(Category);

User.hasMany(Customer);
Customer.belongsTo(User);

User.hasMany(Invoice);
Invoice.belongsTo(User);

User.hasMany(Order);
Order.belongsTo(User);

Cart.hasMany(User);
User.belongsTo(Cart);

User.hasMany(Cookie);
Cookie.belongsTo(User);

User.hasMany(OrderItem);
OrderItem.belongsTo(User);

User.hasMany(Product);
Product.belongsTo(User);

User.hasMany(Shipment);
Shipment.belongsTo(User);

User.hasMany(ShippingProfiles);
ShippingProfiles.belongsTo(User);

User.hasMany(Billing);
Billing.belongsTo(User);

Billing.hasMany(Order);
Order.belongsTo(Billing);

Carrier.hasMany(CarrierPrice);
CarrierPrice.belongsTo(Carrier);

Deci.hasMany(CarrierPrice);
CarrierPrice.belongsTo(Deci);

Carrier.hasMany(Shipment)
Shipment.belongsTo(Carrier);

Order.hasMany(OrderItem);
OrderItem.belongsTo(Order);

Variant.hasMany(OrderItem, { foreignKey: 'variant_id' });
OrderItem.belongsTo(Variant, { as: 'variantRef', foreignKey: 'variant_id' });

Shipment.hasMany(Order);
Order.belongsTo(Shipment);

ShipmentStatus.hasMany(Shipment);
Shipment.belongsTo(ShipmentStatus);

Invoice.hasMany(Order);
Order.belongsTo(Invoice);

// InvoiceLineItems associations
Invoice.hasMany(InvoiceLineItems);
InvoiceLineItems.belongsTo(Invoice);

OrderStatus.hasMany(Order);
Order.belongsTo(OrderStatus);

OrderItemStatus.hasMany(OrderItem);
OrderItem.belongsTo(OrderItemStatus);


Subcategory.hasMany(Product);
Product.belongsTo(Subcategory);

Category.hasMany(Product)
Product.belongsTo(Category);

Category.hasMany(Variant)
Variant.belongsTo(Category)

Subcategory.hasMany(Variant)
Variant.belongsTo(Subcategory)

Product.hasMany(Variant)
Variant.belongsTo(Product)

Variant.hasMany(VariantImages);
VariantImages.belongsTo(Variant);

Image.hasMany(VariantImages);
VariantImages.belongsTo(Image);

Subcategory.hasMany(SubcategoryImages);
SubcategoryImages.belongsTo(Subcategory);

Image.hasMany(SubcategoryImages);
SubcategoryImages.belongsTo(Image);

Product.hasMany(ProductImages);
ProductImages.belongsTo(Product);

Image.hasMany(ProductImages);
ProductImages.belongsTo(Image);

Spesification.hasMany(SpesificationImages);
SpesificationImages.belongsTo(Spesification);

Image.hasMany(SpesificationImages);
SpesificationImages.belongsTo(Image);


// CatalogNode - self-referencing tree, replaces the fixed-depth
// Category/Subcategory/Product chain above. See
// docs/superpowers/specs/2026-10-22-unlimited-catalog-hierarchy-design.md.
CatalogNode.belongsTo(CatalogNode, { as: 'parent', foreignKey: 'parentId' })
CatalogNode.hasMany(CatalogNode, { as: 'children', foreignKey: 'parentId' })

CatalogNode.hasMany(Variant, { as: 'variants', foreignKey: 'nodeId' })
Variant.belongsTo(CatalogNode, { as: 'catalogNode', foreignKey: 'nodeId' })

CatalogNode.hasMany(CatalogNodeImages, { as: 'images', foreignKey: 'nodeId' })
CatalogNodeImages.belongsTo(CatalogNode, { as: 'catalogNode', foreignKey: 'nodeId' })

// constraints: false - same pre-existing condition as the description_id
// note below: the live "image" table's id column has no PK/unique
// constraint either, so a real FK to it fails CatalogNodeImages' CREATE
// TABLE at sync time the same way.
Image.hasMany(CatalogNodeImages, { foreignKey: 'imageId', constraints: false })
CatalogNodeImages.belongsTo(Image, { foreignKey: 'imageId', constraints: false })

// constraints: false - the live "description" table's id column has no
// PK/unique constraint at the DB level (the same pre-existing condition
// documented on Order<->DiscountCodeRedemption and Order<->OrderAuditLog
// below), so a real FK to it fails CatalogNode's CREATE TABLE at sync time.
Description.hasMany(CatalogNode, { foreignKey: 'description_id', constraints: false })
CatalogNode.belongsTo(Description, { as: 'desc', foreignKey: 'description_id', constraints: false })

Description.hasMany(Product, {foreignKey: 'description_id'})
Product.belongsTo(Description, {as: "desc1" , foreignKey: 'description_id'})

Description.hasMany(Subcategory, {foreignKey: 'description_id'})
Subcategory.belongsTo(Description, {as: "desc2" , foreignKey: 'description_id'})


Variant.hasMany(SpecialPrices)
SpecialPrices.belongsTo(Variant)

User.hasMany(SpecialPrices)
SpecialPrices.belongsTo(User)

// Claims
User.hasMany(Claim)
Claim.belongsTo(User)

// Variant audit log
Variant.hasMany(VariantAuditLog)
VariantAuditLog.belongsTo(Variant)
User.hasMany(VariantAuditLog)
VariantAuditLog.belongsTo(User)

Customer.hasMany(Transaction)
Transaction.belongsTo(Customer)

Customer.hasMany(Order)
Order.belongsTo(Customer);

Order.hasMany(Transaction)
Transaction.belongsTo(Order);

Variant.hasMany(Featured, {
  foreignKey: "source_id",
  as: "FPT"
});

Variant.hasMany(Featured, {
  foreignKey: "target_id",
  as: "featuredSources"
});

Featured.belongsTo(Variant, {
  foreignKey: "source_id",
  as: "source"
});

Featured.belongsTo(Variant, {
  foreignKey: "target_id",
  as: "target"
});

// Discount codes
DiscountCode.hasMany(DiscountCodeRedemption)
DiscountCodeRedemption.belongsTo(DiscountCode)
User.hasMany(DiscountCodeRedemption)
DiscountCodeRedemption.belongsTo(User)
// constraints: false - the live "order" table's id column has no PK/unique
// constraint at the DB level (a pre-existing condition, not something this
// association should try to fix), so a real FK to it fails at sync time.
// Every other order_id FK in this codebase is similarly DB-unenforced.
Order.hasOne(DiscountCodeRedemption, { constraints: false })
DiscountCodeRedemption.belongsTo(Order, { constraints: false })
DiscountCode.hasMany(Order)
Order.belongsTo(DiscountCode)

// Pricing audit log (SpecialPrices + discountPercent changes)
User.hasMany(PricingAuditLog, { as: 'pricingAuditLog', foreignKey: 'targetUserId' })
PricingAuditLog.belongsTo(User, { as: 'targetUser', foreignKey: 'targetUserId' })
User.hasMany(PricingAuditLog, { as: 'pricingAuditActions', foreignKey: 'actorUserId' })
PricingAuditLog.belongsTo(User, { as: 'actor', foreignKey: 'actorUserId' })
Variant.hasMany(PricingAuditLog, { foreignKey: 'variantId' })
PricingAuditLog.belongsTo(Variant, { foreignKey: 'variantId' })

// Order audit log (status changes + refunds). constraints: false - see the
// identical note on DiscountCode<->Order above: the live "order" table's id
// column has no PK/unique constraint, so a real FK to it fails at sync time.
Order.hasMany(OrderAuditLog, { constraints: false })
OrderAuditLog.belongsTo(Order, { constraints: false })
User.hasMany(OrderAuditLog, { as: 'orderAuditActions', foreignKey: 'actorUserId' })
OrderAuditLog.belongsTo(User, { as: 'actor', foreignKey: 'actorUserId' })

// Item-level refund log - never mutates OrderItem itself, see the model's
// own comment for why.
OrderItem.hasMany(OrderItemRefund)
OrderItemRefund.belongsTo(OrderItem)
User.hasMany(OrderItemRefund, { as: 'itemRefundActions', foreignKey: 'actorUserId' })
OrderItemRefund.belongsTo(User, { as: 'actor', foreignKey: 'actorUserId' })


module.exports = {
		User,
		Product,
		Order,
		OrderStatus,
		OrderItem,
		OrderItemStatus,
		Shipment,
		ShipmentStatus,
		Customer,
		Carrier,
		CarrierPrice,
		Deci,
		Category,
		Subcategory,
		Description,
		Invoice,
		Cart,
		Cookie,
		Transaction,
		ProductImages,
		VariantImages,
		SubcategoryImages,
		SpesificationImages,
		Spesification,
		Variant,
		SpecialPrices,
		Dimensions,
		PackageInfo,
		PalletInfo,
		ShippingProfiles,
		Image,
		Price,
		Featured,
		Claim,
		Billing,
		VariantAuditLog,
		DiscountCode,
		DiscountCodeRedemption,
		PricingAuditLog,
		OrderAuditLog,
		OrderItemRefund,
		InvoiceLineItems,
		CatalogNode,
		CatalogNodeImages,
		ShippingQuote,
		CheckoutDraft,
		ShipFromAddress
	};
