// config.js — Point the app at your live backend.
//
// Easiest option: deploy server/ and leave apiBase empty. The app will call
// /api on the same origin because the backend also serves these web files.
//
// For the Android APK, paste your public backend URL below, e.g.:
//   apiBase: "https://smartpos-abc.onrender.com/api"
// You can also set it at runtime from the ⚙ Settings button in the app.
window.SMARTPOS_CONFIG = {
  apiBase: "",
  currency: "₹",
  defaultTaxPercent: 5
};
