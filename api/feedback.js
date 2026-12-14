// Vercel entry point -> Netlify feedback function.
const { handler } = require("../netlify/functions/feedback");
module.exports = require("./_bridge")(handler);
