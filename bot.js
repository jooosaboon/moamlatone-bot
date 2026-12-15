const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const Parser = require('rss-parser');
const puppeteer = require('puppeteer');
const { GoogleGenerativeAI } = require('@google/generative-ai');

// قراءة المفاتيح من GitHub Secrets
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const STUDIO_USER = process.env.STUDIO_USER;
const STUDIO_PASS = process.env.STUDIO_PASS;
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;

const STUDIO_LOGIN_URL = 'https://news.moamlatone.com/studio';
const STUDIO_NEW_URL = 'https://news.moamlatone.com/studio/#/new';

const RSS_FEEDS = [
  'https://almalnews.com/feed/',
  'https://www.youm7.com/rss/SectionRss?SectionID=297',
  'https://www.masrawy.com/rss/feed/206/rss.aspx',
  'https://amwalalghad.com/feed/'
];

const parser = new Parser({
  customFields: {
    item: [
      ['media:content', 'mediaContent', { keepArray: true }],
      ['media:thumbnail', 'mediaThumbnail'],
      ['enclosure', 'enclosure']
    ]
  },
  headers: {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
  }
});

const genAI = new GoogleGenerativeAI(GEMINI_API_KEY);

// استخراج رابط الصورة من عناصر الـ RSS
function extractImageUrl(item) {
  if (item.enclosure && item.enclosure.url && item.enclosure.url.match(/\.(jpg|jpeg|png|webp)/i)) {
    return item.enclosure.url;
  }
  if (item.mediaContent && item.mediaContent[0] && item.mediaContent[0].$ && item.mediaContent[0].$.url) {
    return item.mediaContent[0].$.url;
  }
  if (item.mediaThumbnail && item.mediaThumbnail.$ && item.mediaThumbnail.$.url) {
    return item.mediaThumbnail.$.url;
  }
  const html = item['content:encoded'] || item.content || '';
  const imgMatch = html.match(/<img[^>]+src=["']([^"']+)["']/i);
  if (imgMatch && imgMatch[1] && !imgMatch[1].includes('pixel') && !imgMatch[1].includes('logo')) {
    return imgMatch[1];
  }
  return null;
}

// تحميل الصورة مؤقتاً لرفعها في الاستوديو
function downloadImage(url, dest) {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https') ? https : http;
    const file = fs.createWriteStream(dest);
    client.get(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, (res) => {
      if (res.statusCode !== 200) {
        fs.unlink(dest, () => {});
        return reject(new Error(`فشل تحميل الصورة: ${res.statusCode}`));
      }
      res.pipe(file);
      file.on('finish', () => file.close(() => resolve(dest)));
    }).on('error', (err) => {
      fs.unlink(dest, () => {});
      reject(err);
    });
  });
}

// إرسال إشعار تليجرام بالرابط
async function sendTelegramAlert(title, category, postUrl) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) return;
  const message = `✅ *تم نشر خبر جديد على معاملات ون*\n\n📰 *العنوان:* ${title}\n📂 *القسم:* ${category}\n🔗 *الرابط:* ${postUrl}`;
  const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`;

  await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: TELEGRAM_CHAT_ID,
      text: message,
      parse_mode: 'Markdown'
    })
  }).catch(err => console.error('خطأ في إرسال إشعار تليجرام:', err.message));
}

async function rewriteNewsWithGemini(title, content) {
  const model = genAI.getGenerativeModel({ model: 'gemini-2.5-flash' });
  const prompt = `
أنت رئيس تحرير اقتصادي محترف لموقع "معاملات ون".
أعد صياغة الخبر الاقتصادي التالي بأسلوب صحفي حصري وجذاب ومتوافق مع السيو (SEO)، مع الحفاظ التام على الأرقام والحقائق دون أي اختلاق.
أرجع النتيجة بصيغة JSON فقط بالشكل التالي دون أي نصوص إضافية:
{
  "title": "عنوان صحفي جذاب ومختصر",
  "summary": "مقدمة موجزة للخبر في سطرين",
  "body": "نص الخبر الكامل مقسم لفقرات احترافية",
  "category": "اقتصاد"
}

العنوان الأصلي: ${title}
التفاصيل: ${content}
`;

  const result = await model.generateContent(prompt);
  const text = result.response.text().replace(/```json|```/g, '').trim();
  return JSON.parse(text);
}

async function run() {
  let published = JSON.parse(fs.readFileSync('published.json', 'utf8'));
  let targetArticle = null;
  const tempImagePath = path.join(__dirname, 'temp_cover.jpg');

  // 1. البحث عن خبر جديد يحتوي على صورة صالحة فقط
  for (const feedUrl of RSS_FEEDS) {
    try {
      console.log(`جاري فحص المصدر: ${feedUrl}`);
      const feed = await parser.parseURL(feedUrl);
      for (const item of feed.items.slice(0, 6)) {
        if (published.includes(item.link)) continue;

        const imgUrl = extractImageUrl(item);
        if (!imgUrl) {
          console.log(`تخطي خبر بدون صورة: ${item.title}`);
          continue;
        }

        try {
          await downloadImage(imgUrl, tempImagePath);
          targetArticle = {
            link: item.link,
            title: item.title,
            content: item.contentSnippet || item.content || item.title,
            imagePath: tempImagePath
          };
          break;
        } catch (imgErr) {
          console.log(`تخطي خبر لتعذر تحميل صورته: ${item.title}`);
        }
      }
      if (targetArticle) break;
    } catch (err) {
      console.error(`خطأ في قراءة ${feedUrl}:`, err.message);
    }
  }

  if (!targetArticle) {
    console.log('لا توجد أخبار جديدة بصور صالحة حالياً.');
    return;
  }

  console.log(`تم اختيار خبر بصورة: ${targetArticle.title}`);

  // 2. إعادة الصياغة عبر Gemini
  const rewritten = await rewriteNewsWithGemini(targetArticle.title, targetArticle.content);

  // 3. النشر في الاستوديو
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });

    await page.goto(STUDIO_LOGIN_URL, { waitUntil: 'networkidle2' });

    const passInput = await page.$('input[type="password"]');
    if (passInput) {
      await page.type('input[type="text"], input[type="email"]', STUDIO_USER, { delay: 40 });
      await page.type('input[type="password"]', STUDIO_PASS, { delay: 40 });
      await page.click('button[type="submit"]');
      await page.waitForNavigation({ waitUntil: 'networkidle2' }).catch(() => {});
    }

    await page.goto(STUDIO_NEW_URL, { waitUntil: 'networkidle2' });
    await new Promise(r => setTimeout(r, 3000));

    // رفع الصورة البارزة (إجباري)
    const fileInput = await page.$('input[type="file"]');
    if (!fileInput) {
      throw new Error('لم يتم العثور على حقل رفع الصورة في الاستوديو - تم إلغاء النشر');
    }
    await fileInput.uploadFile(targetArticle.imagePath);
    await new Promise(r => setTimeout(r, 3000)); // انتظار رفع الصورة

    // إدخال العنوان
    const titleSelector = 'input[placeholder*="عنوان"], input[name="title"], input[type="text"]';
    await page.waitForSelector(titleSelector, { timeout: 10000 });
    await page.type(titleSelector, rewritten.title, { delay: 20 });

    // إدخال المحتوى
    const editorSelector = 'textarea, [contenteditable="true"]';
    await page.waitForSelector(editorSelector, { timeout: 10000 });
    await page.type(editorSelector, rewritten.body, { delay: 10 });

    // الضغط على زر النشر
    const publishClicked = await page.evaluate(() => {
      const buttons = Array.from(document.querySelectorAll('button'));
      const targetBtn = buttons.find(b => b.innerText.includes('نشر'));
      if (targetBtn) {
        targetBtn.click();
        return true;
      }
      return false;
    });

    if (!publishClicked) {
      throw new Error('لم يتم العثور على زر النشر');
    }

    await new Promise(r => setTimeout(r, 5000));

    // محاولة التقاط رابط الخبر المنشور من الصفحة أو من قائمة الأخبار
    const publishedUrl = await page.evaluate(() => {
      const linkEl = document.querySelector('a[href*="/n/"]');
      return linkEl ? linkEl.href : 'https://news.moamlatone.com';
    });

    console.log('تم النشر بنجاح! الرابط:', publishedUrl);

    // 4. إرسال الرابط على تليجرام
    await sendTelegramAlert(rewritten.title, rewritten.category, publishedUrl);

    // 5. حفظ الرابط الأصلي في الأرشيف
    published.push(targetArticle.link);
    if (published.length > 500) published = published.slice(-500);
    fs.writeFileSync('published.json', JSON.stringify(published, null, 2));

  } finally {
    if (fs.existsSync(tempImagePath)) fs.unlinkSync(tempImagePath);
    await browser.close();
  }
}

run().catch(err => {
  console.error('فشلت العملية:', err);
  process.exit(1);
});
