require("dotenv").config();
const express = require("express");
const cors = require("cors");
const Groq = require("groq-sdk/index.js");
const axios = require("axios");
const { extract } = require("@extractus/article-extractor");
const cheerio = require("cheerio");

const app = express();
app.use(cors());
app.use(express.json({ limit: '50mb' }));

const groq = new Groq({
    apiKey: process.env.GROQ_API_KEY
});

function extractTextFromHTML(html) {
    const $ = cheerio.load(html);
    
    $('script, style, nav, header, footer, .advertisement, .ads, .sidebar').remove();
    
    let content = '';
    
    const selectors = [
        'article', '.story-body', '.story-content', '.post-content', 
        '.entry-content', '.article-content', '.content', 'main',
        '.blog-post', '.post', '.story-text', '.article-body'
    ];
    
    for (const selector of selectors) {
        const el = $(selector);
        if (el.length > 0) {
            content = el.text().trim();
            if (content.length > 200) break;
        }
    }
    
    if (content.length < 200) {
        content = $('body').text().trim();
    }
    
    content = content.replace(/\s+/g, ' ').replace(/\n+/g, '\n').trim();
    return content;
}

app.get("/", (req, res) => {
    res.send("Server Running");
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
                            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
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
                            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                            'Accept-Language': 'en-US,en;q=0.5',
                            'Accept-Encoding': 'gzip, deflate, br'
                        },
                        maxRedirects: 5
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
        console.log("Content preview:", content.substring(0, 200) + "...");

        // ==========================================
        // DETAILED SUMMARY - INCREASED TOKENS
        // ==========================================
        const completion = await groq.chat.completions.create({
            model: "llama-3.3-70b-versatile",
            messages: [
                {
                    role: "system",
                    content: `You are a professional AI summarizer. 
                    
CRITICAL RULES:
- Provide a VERY DETAILED and COMPREHENSIVE summary (minimum 300 words)
- Include ALL main points, arguments, and key details
- Write in complete paragraphs with proper structure
- Include specific examples, data points, and important quotes
- Capture the author's complete argument and reasoning
- Explain complex concepts clearly
- Don't skip any important information
- Format: 5-7 detailed paragraphs
- No bullet points, no markdown
- Write in a clear, professional tone`
                },
                {
                    role: "user",
                    content: `Provide a VERY DETAILED and COMPREHENSIVE summary of this article. Include ALL important points, arguments, examples, and key details. Write at least 300 words:\n\n${content.substring(0, 10000)}`
                }
            ],
            temperature: 0.5,
            max_tokens: 2500  // Increased from 2000 to 2500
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
app.listen(PORT, () => {
    console.log("Server running on http://localhost:" + PORT);
});