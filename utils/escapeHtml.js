const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

const escapeHtml = (value) =>
  value == null ? '' : String(value).replace(/[&<>"']/g, (char) => ENTITIES[char])

module.exports = escapeHtml
