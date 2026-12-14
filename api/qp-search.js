// Vercel entry point -> Netlify qp-search function.
const { handler } = require("../netlify/functions/qp-search");
module.exports = require("./_bridge")(handler);
