// Vercel entry point -> Netlify chat function (netlify/functions/chat.js).
const { handler } = require("../netlify/functions/chat");
module.exports = require("./_bridge")(handler);
