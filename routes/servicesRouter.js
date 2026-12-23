const express = require("express");
const axios = require("axios");
const getUpsToken = require("../utils/getUpsToken");
const findState = require("../utils/findState");
const { getUpsBaseUrl } = require("../utils/upsBaseUrl");
const { calculatePalletPacking } = require("../utils/palletPacking");
const { Variant } = require("../db/models");
const { recordQuotes, quoteKey } = require("../utils/shippingQuotes");
const { shippingRateLimiter } = require("../middleware/rateLimiters");
const { parcelPackages } = require("../utils/parcelPackages");
const { getActiveShipFrom } = require("../controller/shipFromController");

const router = express.Router();
router.use(shippingRateLimiter);

// A missing body or recipient used to throw outside any try/catch - in an
// async handler that is an unhandled rejection, which stops the process.
router.use((req, res, next) => {
  const { recipient, items } = req.body || {};
  if (!recipient || typeof recipient !== "object" || !/^\d{5}(-\d{4})?$/.test(String(recipient.PostalCode || "").trim())) {
    return res.status(400).json({ error: "A valid 5-digit ZIP code is required." });
  }
  if (!Array.isArray(items) || items.length === 0 || items.some((i) => !i || !Number.isInteger(Number(i.quantity)) || Number(i.quantity) < 1)) {
    return res.status(400).json({ error: "items is required and every quantity must be a positive whole number." });
  }
  next();
});

// Carrier lookups take 15-30 seconds. The same cart to the same ZIP within
// ten minutes (a page reload, going back to edit the name) gets the answer
// it got before. shortcut: per-process memory, fine for one API instance; move to the database if the API is ever scaled out.
const RATE_CACHE_TTL_MS = 10 * 60 * 1000;
const rateCache = new Map();
const cachedRates = (key) => {
  const hit = rateCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.body;
  rateCache.delete(key);
  return null;
};
const rememberRates = (key, body) => {
  if (rateCache.size >= 500) rateCache.clear();
  rateCache.set(key, { body, expires: Date.now() + RATE_CACHE_TTL_MS });
};

// The state has to belong to the ZIP code; "Richardson, TX 89403" (a Nevada
// ZIP) used to be quoted as if it were a real address.
async function stateMismatch(recipient) {
  if (!recipient.StateProvinceCode) return null;
  let zipState;
  try {
    zipState = await findState(String(recipient.PostalCode).trim().slice(0, 5));
  } catch (err) {
    return err.message === "Invalid ZIP code" ? "Invalid or unsupported ZIP code" : null; // lookup service down: don't block checkout
  }
  return zipState.toUpperCase() === String(recipient.StateProvinceCode).trim().toUpperCase()
    ? null
    : `ZIP code ${recipient.PostalCode} is in ${zipState}, not ${recipient.StateProvinceCode}. Please check the address.`;
}

// AppError carries the HTTP code in statusCode and the string "fail"/"error"
// in status; passing that string to res.status() throws inside the handler
// and takes the whole process down. Always resolve to a real status code.
// UPS returns amounts as strings ("653.28") while Taibeta returns numbers;
// the storefront does arithmetic on priceTotal, so always hand it a number.
const toPrice = (value) => {
  const price = Number(value);
  return value != null && value !== "" && Number.isFinite(price) ? price : null;
};

const httpStatusOf = (err) => {
  const code = Number.isInteger(err.statusCode) ? err.statusCode : err.status;
  return Number.isInteger(code) && code >= 400 && code <= 599 ? code : 500;
};

// Every carrier call of one request shares a 15 s deadline (UPS token and rate
// calls included), so the shipping step answers within ~20 s with the ZIP lookup.
const CARRIER_TIMEOUT_MS = 15000;

// Express 4 does not catch a rejected async handler: the request would hang.
const answerOrFail = (handler) => (req, res) =>
  handler(req, res).catch((err) => {
    console.error("Shipping endpoint error:", err?.response?.data || err?.message || err);
    if (!res.headersSent) res.status(500).json({ error: "Shipping service temporarily unavailable" });
  });

const serviceCodes = {
  "03": "UPS Ground",
  "02": "UPS 2nd Day Air",
  "01": "UPS Next Day Air"
};

// Rates are quoted from the address the admin panel marks as default
// (Settings > Ship-from addresses), looked up on every request.
const upsShipper = (shipFrom) => ({
  Name: "ESK Packaging LLC",
  ShipperNumber: process.env.UPS_ACCOUNT_NUMBER,
  Address: {
    AddressLine: [shipFrom.addressLine],
    City: shipFrom.city,
    StateProvinceCode: shipFrom.state,
    PostalCode: shipFrom.zip,
    CountryCode: "US",
  },
});

// Resolves cart items (variantId + quantity) into real pack_* dimensions
// from the DB and runs the pallet-packing calculation server-side - the
// client never computes or sends package dimensions itself, so a stale/
// tampered cart can't understate what actually ships.
async function resolvePalletsFromItems(items) {
  if (!Array.isArray(items) || items.length === 0) {
    const err = new Error("items is required and must be a non-empty array");
    err.status = 400;
    throw err;
  }

  const variantIds = items.map((i) => Number(i.variantId));
  const variants = await Variant.findAll({ where: { id: variantIds } });
  const variantById = new Map(variants.map((v) => [v.id, v]));

  const packItems = items.map((i) => {
    const variant = variantById.get(Number(i.variantId));
    if (!variant) {
      const err = new Error(`Variant ${i.variantId} not found`);
      err.status = 400;
      throw err;
    }
    return {
      sku: variant.title || String(variant.id),
      length: variant.pack_length,
      width: variant.pack_width,
      height: variant.pack_height,
      weight: variant.pack_weight,
      quantity: i.quantity,
    };
  });

  // parcels is null when the cart is too big or heavy to go as UPS boxes.
  return { ...calculatePalletPacking(packItems), parcels: parcelPackages(packItems) };
}

// Builds one UPS Package entry per pallet - previously only ever sent the
// first pallet, making every pallet after the first invisible to the rate
// quote.
function palletsToUpsPackages(pallets) {
  return pallets.map((p) => ({ // also used for plain boxes - same shape
    PackagingType: {
      Code: "02",
      Description: "Package - Large or Pallet",
    },
    Dimensions: {
      UnitOfMeasurement: { Code: "IN" },
      Length: String(p.length),
      Width: String(p.width),
      Height: String(p.height),
    },
    PackageWeight: {
      UnitOfMeasurement: { Code: "LBS" },
      Weight: String(Math.ceil(p.weight)),
    },
  }));
}

// Same fix on the Taibeta side - one Commodities entry per pallet.
// FreightClass, NMFC, Description (and AdditionalMarkings, UNNumber, PackingGroup) are
// hard-coded placeholders (Swagger-style "string"/1), not derived from the cart: confirm with Taibeta.
function palletsToTaibetaCommodities(pallets) {
  return pallets.map((p) => ({
    HandlingQuantity: 1,
    PackagingType: 120,
    Length: p.length,
    Width: p.width,
    Height: p.height,
    WeightTotal: Math.ceil(p.weight),
    HazardousMaterial: false,
    PiecesTotal: 1,
    FreightClass: 1,
    NMFC: "string",
    Description: "string",
    AdditionalMarkings: "string",
    UNNumber: "string",
    PackingGroup: 1,
  }));
}

router.post("/sending-options", answerOrFail(async (req, res) => {
  const { recipient, items } = req.body;

  let pallets;
  try {
    ({ pallets } = await resolvePalletsFromItems(items));
  } catch (err) {
    return res.status(httpStatusOf(err)).json({ error: err.message });
  }

  const shipFrom = await getActiveShipFrom();
  // The caller (CalculateShippingModal.js) only collects a zip code, no
  // state - Taibeta rejects a quote request without one.
  let destinationState = recipient?.StateProvinceCode;
  if (!destinationState) {
    try {
      destinationState = await findState(recipient?.PostalCode);
    } catch (err) {
      return res.status(400).json({ error: "Invalid or unsupported ZIP code" });
    }
  }

  try {
    const response = await axios.put(
      "https://www.taibeta.net/PublicAPI/Shipping/getRateQuote",
      {
        authenticationKey: process.env.TAIBETA_API_KEY,
        originZipCode: shipFrom.zip,
        originState: shipFrom.state,
        originCountry: 1,
        destinationZipCode: recipient?.PostalCode,
        destinationState,
        destinationCountry: 1,
        Commodities: palletsToTaibetaCommodities(pallets),
        WeightUnits: 1,
        DimensionUnits: 1,
        LegacySupport: false,
        CustomerReferenceNumber: "string",
      },
      { signal: AbortSignal.timeout(CARRIER_TIMEOUT_MS) }
    );
    if (!Array.isArray(response.data)) {
      console.error("Taibeta sending-options unexpected response:", response.data);
      return res.status(500).json({ error: "Shipping service temporarily unavailable" });
    }
    const sortedResponse = response.data.sort((a, b) => a.priceTotal - b.priceTotal);
    const quoted = sortedResponse.slice(0, 10);
    await recordQuotes(items, recipient.PostalCode, quoted);
    res.json(quoted);
  } catch (error) {
    console.error("Sending options error:", error?.response?.data || error.message);
    res.status(500).json({ error: "Shipping service temporarily unavailable" });
  }

}));


// `source` ("ups" or "freight") asks one carrier group only, so the storefront
// can send both at once and show whichever answers first. Without it, both.
router.post("/combined-shipping-options", answerOrFail(async (req, res) => {
  const { recipient, items, source } = req.body;
  if (source !== undefined && source !== "ups" && source !== "freight") {
    return res.status(400).json({ error: 'source must be "ups" or "freight".' });
  }
  const wantUps = source !== "freight";
  const wantFreight = source !== "ups";

  const cacheKey = `${quoteKey(items.map((i) => ({ id: i.variantId, quantity: i.quantity })), recipient.PostalCode)}|${String(recipient.StateProvinceCode || "").toUpperCase()}|${source || "all"}`;
  const cached = cachedRates(cacheKey);
  if (cached) {
    // Recorded again so the quote stays valid for payment as long as it is shown.
    await recordQuotes(items, recipient.PostalCode, cached.options);
    return res.json(cached);
  }

  let pallets, totalWeight, totalDeci, parcels;
  try {
    ({ pallets, totalWeight, totalDeci, parcels } = await resolvePalletsFromItems(items));
  } catch (err) {
    return res.status(httpStatusOf(err)).json({ error: err.message });
  }
  const shipFrom = await getActiveShipFrom();
  const mismatch = await stateMismatch(recipient);
  if (mismatch) return res.status(400).json({ error: mismatch });

  // UPS only carries boxes. A pallet-sized "package" is always refused, which
  // is why no UPS option ever appeared - small carts were quoted as freight only.
  const upsPackages = parcels ? palletsToUpsPackages(parcels) : null;
  const taibetaCommodities = palletsToTaibetaCommodities(pallets);
  const signal = AbortSignal.timeout(CARRIER_TIMEOUT_MS);

  try {
    // UPS ve Taibeta API isteklerini Promise.all ile çalıştırıyoruz
    const [upsResult, taibetaResult] = await Promise.all([
      // UPS Request (resilient)
      (async () => {
        if (!wantUps || !upsPackages) return [];
        try {
          const token = await getUpsToken(signal);
          const results = await Promise.allSettled(
            Object.entries(serviceCodes).map(async ([code, name]) => {
              const response = await axios.post(
                `${getUpsBaseUrl()}/api/rating/v1/Rate`,
                {
                  RateRequest: {
                    Request: { RequestOption: "Rate" },
                    Shipment: {
                      Shipper: upsShipper(shipFrom),
                      ShipTo: {
                        Name: "Customer",
                        Address: {
                          AddressLine: recipient.AddressLine || ["Unknown"],
                          City: recipient.City || "Unknown",
                          StateProvinceCode: recipient.StateProvinceCode,
                          PostalCode: recipient.PostalCode,
                          CountryCode: "US",
                        },
                      },
                      Package: upsPackages,
                      Service: { Code: code },
                    },
                  },
                },
                {
                  headers: {
                    Authorization: `Bearer ${token}`,
                    "Content-Type": "application/json",
                  },
                  signal,
                }
              );

              const data = response.data.RateResponse?.RatedShipment;
              return {
                shippingOption: "UPS",
                carrierName: name,
                priceTotal: toPrice(data?.TotalCharges?.MonetaryValue),
                apiQuoteNumber: null,
                carrierSCAC: null,
              };
            })
          );

          results
            .filter((r) => r.status === "rejected")
            .forEach((r) => console.error("UPS rate request rejected:", JSON.stringify(r.reason?.response?.data) || r.reason?.message));

          return results
            .filter((r) => r.status === "fulfilled")
            .map((r) => r.value);
        } catch (err) {
          console.error("UPS combined request failed:", err.response?.data || err.message);
          return [];
        }
      })(),

      // Taibeta Request (resilient + include state)
      (async () => {
        if (!wantFreight) return [];
        try {
          const response = await axios.put(
            "https://www.taibeta.net/PublicAPI/Shipping/getRateQuote",
            {
              authenticationKey: process.env.TAIBETA_API_KEY,
              originZipCode: shipFrom.zip,
              originState: shipFrom.state,
              originCountry: 1,
              destinationZipCode: recipient?.PostalCode,
              destinationState: recipient?.StateProvinceCode || null,
              destinationCity: recipient?.City || null,
              destinationCountry: 1,
              Commodities: taibetaCommodities,
              WeightUnits: 1,
              DimensionUnits: 1,
              LegacySupport: false,
            },
            { signal }
          );
          if (!Array.isArray(response.data)) return [];

          return response.data
            .sort((a, b) => a.priceTotal - b.priceTotal) // en ucuzdan pahalıya
            .slice(0, 6) // ilk 6
            .map((item) => ({
              shippingOption: "Taibeta",
              carrierName: item.carrierName,
              priceTotal: item.priceTotal,
              apiQuoteNumber: item.apiQuoteNumber || null,
              carrierSCAC: item.carrierSCAC || null,
            }));
        } catch (err) {
          console.error("Taibeta combined request failed:", err.response?.data || err.message);
          return [];
        }
      })(),
    ]);

    // Her iki sağlayıcıdan gelen sonuçları birleştir, fiyata göre sırala ve ilk 6'sını gönder
    const combinedResults = [...(upsResult || []), ...(taibetaResult || [])];

    // Fiyata göre sırala (en ucuzdan pahalıya)
    const sortedResults = combinedResults
      .filter(item => item.priceTotal !== null && item.priceTotal !== undefined)
      .sort((a, b) => parseFloat(a.priceTotal) - parseFloat(b.priceTotal))
      .slice(0, 6); // İlk 6 tane

    await recordQuotes(items, recipient.PostalCode, sortedResults);

    const body = { options: sortedResults, packing: { pallets, totalWeight, totalDeci } };
    // An empty answer is usually a carrier hiccup - let the next try ask again.
    if (sortedResults.length > 0) rememberRates(cacheKey, body);
    res.json(body);
  } catch (error) {
    console.error("Combined shipping error:", error.response?.data || error.message);
    res.status(500).json({ error: "Shipping service temporarily unavailable" });
  }
}));


module.exports = router;
