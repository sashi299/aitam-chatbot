// Vercel entry point -> Netlify health function (netlify/functions/health.js).
const { handler } = require("../netlify/functions/health");
module.exports = require("./_bridge")(handler);
