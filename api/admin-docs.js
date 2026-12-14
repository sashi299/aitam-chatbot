// Vercel entry point -> Netlify admin-docs function.
const { handler } = require("../netlify/functions/admin-docs");
module.exports = require("./_bridge")(handler);
