const { ShippingProfiles } = require("../db/models");
const AppError = require("../utils/appError");

const getShippingprofiles = async (userId) => {
  return await ShippingProfiles.findAll({ where: { userId }, order: [['id', 'DESC']] });
};

// Keeps a request body from overwriting id/userId (or anything that isn't a
// real column) - the body used to be spread straight into the model.
const PROTECTED_FIELDS = new Set(['id', 'userId', 'createdAt', 'updatedAt']);
const pickEditableFields = (body = {}) => {
  const fields = {};
  for (const key of Object.keys(ShippingProfiles.rawAttributes)) {
    if (!PROTECTED_FIELDS.has(key) && body[key] !== undefined) fields[key] = body[key];
  }
  return fields;
};

// Owners may only touch their own rows; admins (ESK_ADMIN's customer screen
// edits/deletes addresses through these same endpoints) may touch any.
const ownershipWhere = (id, userId, isAdmin) => (isAdmin ? { id } : { id, userId });

const saveShippingprofiles = async ({ user, body }) => {
  if (!user || !user.id) throw new AppError("User not found!", 401);
  return ShippingProfiles.create({ ...pickEditableFields(body), userId: user.id });
};

const editShippingprofiles = async ({ id, userId, isAdmin, addressInfo }) => {
  if (!id) throw new AppError("Id not found!", 400);
  return await ShippingProfiles.update(
    pickEditableFields(addressInfo),
    { where: ownershipWhere(id, userId, isAdmin) }
  );
};

const deleteShippingprofiles = async ({ id, userId, isAdmin }) => {
  const deletedCount = await ShippingProfiles.destroy({ where: ownershipWhere(id, userId, isAdmin) });
  if (deletedCount === 0) {
    throw new AppError("Shipping profile not found or could not be deleted!", 404);
  }
  return 1;
};

module.exports = {
  getShippingprofiles,
  saveShippingprofiles,
  editShippingprofiles,
  deleteShippingprofiles,
  pickEditableFields,
  ownershipWhere,
};
