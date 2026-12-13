// UPS small-package limits (US domestic): 150 lb per box, longest side up to
// 108 in, length + girth up to 165 in. MAX_BOXES is our own cut-off - beyond
// it a pallet is the sensible way to ship, and freight quotes cover that.
const MAX_WEIGHT_LB = 150
const MAX_LENGTH_IN = 108
const MAX_LENGTH_PLUS_GIRTH_IN = 165
const MAX_BOXES = 20

// items: [{ length, width, height, weight, quantity }] - one box per unit,
// same pack_* data the pallet calculation uses. Returns the list of boxes, or
// null when this cart cannot go as UPS parcels (too many, too big, too heavy,
// or dimensions missing).
const parcelPackages = (items) => {
    const boxes = []
    for (const item of items || []) {
        const quantity = Number(item.quantity)
        const [length, width, height] = [item.length, item.width, item.height].map(Number).sort((a, b) => b - a)
        const weight = Number(item.weight)
        if (![length, width, height, weight].every((n) => Number.isFinite(n) && n > 0)) return null
        if (weight > MAX_WEIGHT_LB || length > MAX_LENGTH_IN) return null
        if (length + 2 * (width + height) > MAX_LENGTH_PLUS_GIRTH_IN) return null
        if (boxes.length + quantity > MAX_BOXES) return null
        for (let i = 0; i < quantity; i++) boxes.push({ length, width, height, weight })
    }
    return boxes.length > 0 ? boxes : null
}

module.exports = { parcelPackages, MAX_BOXES }
