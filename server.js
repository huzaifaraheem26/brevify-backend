require("dotenv").config();
const express = require("express");
const cors = require("cors");
const Groq = require("groq-sdk");
const axios = require("axios");
const { extract } = require("@extractus/article-extractor");
const cheerio = require("cheerio");

const app = express();

// ==========================================
// CORS
// cors() handles preflight (OPTIONS) automatically, so no manual
// app.options() handler is needed. On Express 5 a bare "*" path
// string throws a path-to-regexp error and crashes on boot.
//
// Set ALLOWED_ORIGINS to a comma-separated list of sites that may call
// this API (e.g. "https://your-site.netlify.app,http://localhost:5500").
// Leave it unset to allow any origin — fine for local dev, but set it
// in the Render dashboard once you know your Netlify URL.
// ==========================================
const allowedOrigins = (process.env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);

app.use(cors({
    origin: (origin, callback) => {
        // No allow-list configured → allow everything (dev-friendly default).
        // No Origin header (curl, server-to-server, same-origin) → allow.
        if (allowedOrigins.length === 0 || !origin) return callback(null, true);
        if (allowedOrigins.includes(origin)) return callback(null, true);
        return callback(new Error(`Origin ${origin} not allowed by CORS`));
    },
    methods: ["GET", "POST", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"]
}));

app.use(express.json({ limit: "50mb" }));

const groq = new Groq({
    apiKey: process.env.GROQ_API_KEY
});

function extractTextFromHTML(html) {
    const $ = cheerio.load(html);
    $("script, style, nav, header, footer, .advertisement, .ads, .sidebar").remove();

    let content = "";
    const selectors = [
        "article", ".story-body", ".story-content", ".post-content",
        ".entry-content", ".article-content", ".content", "main",
        ".blog-post", ".post", ".story-text", ".article-body"
    ];

    for (const selector of selectors) {
        const el = $(selector);
        if (el.length > 0) {
            content = el.text().trim();
            if (content.length > 200) break;
        }
    }

    if (content.length < 200) {
        content = $("body").text().trim();
    }

    content = content.replace(/\s+/g, " ").replace(/\n+/g, "\n").trim();
    return content;
}

// Health check / root — Render pings this to confirm the service is up.
app.get("/", (req, res) => {
    res.json({ status: "ok", service: "brevify-backend" });
});

app.post("/summarize", async (req, res) => {
    try {
        const { text } = req.body;
        console.log("Input:", text?.substring(0, 80));

        if (!text || text.trim().length === 0) {
            return res.status(400).json({
                success: false,
                message: "Please enter text or URL"
            });
        }

        let content = text.trim();

        if (text.startsWith("http://") || text.startsWith("https://")) {
            try {
                console.log("Extracting URL:", text);

                let article = null;
                try {
                    article = await extract(text, {
                        headers: {
                            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
                        }
                    });
                } catch (e) {
                    console.log("Extractor failed:", e.message);
                }

                if (article && article.content && article.content.length > 200) {
                    content = article.content;
                    console.log("Extracted via article-extractor, length:", content.length);
                } else {
                    console.log("Using fallback extraction...");
                    const response = await axios.get(text, {
                        timeout: 15000,
                        headers: {
                            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
                        }
                    });

                    if (response.status === 200) {
                        const extractedText = extractTextFromHTML(response.data);
                        if (extractedText && extractedText.length > 200) {
                            content = extractedText;
                            console.log("Extracted via fallback, length:", content.length);
                        } else {
                            return res.status(400).json({
                                success: false,
                                message: "Could not extract article. Please paste text directly."
                            });
                        }
                    } else {
                        return res.status(400).json({
                            success: false,
                            message: "URL returned status: " + response.status
                        });
                    }
                }
            } catch (err) {
                console.log("Extraction Error:", err.message);
                return res.status(400).json({
                    success: false,
                    message: "Could not fetch URL. Please paste text directly."
                });
            }
        }

        if (content.length < 50) {
            return res.status(400).json({
                success: false,
                message: "Text is too short. Please provide at least 50 characters."
            });
        }

        console.log("Sending to Groq...");

        const completion = await groq.chat.completions.create({
            model: "llama-3.3-70b-versatile",
            messages: [
                {
                    role: "system",
                    content: "Summarize in 5-7 bullet points. No headings. No markdown. Keep it concise."
                },
                {
                    role: "user",
                    content: `Summarize this article in 5-7 bullet points:\n\n${content.substring(0, 3000)}`
                }
            ],
            temperature: 0.3,
            max_tokens: 400
        });

        const summary = completion.choices[0].message.content.trim();
        console.log("Summary generated, length:", summary.length);

        res.json({
            success: true,
            summary: summary
        });

    } catch (error) {
        console.error("Server Error:", error.message);
        res.status(500).json({
            success: false,
            message: error.message || "Server error"
        });
    }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on port ${PORT}`);
});
