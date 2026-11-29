const express = require("express");
const mongoose = require("mongoose");
const cloudinary = require("cloudinary").v2; // reads CLOUDINARY_URL automatically

const crypto = require("crypto");

// There is no built-in fallback password. If ADMIN_PASSWORD is missing in Render, every admin action is refused.
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "";
if (!ADMIN_PASSWORD) console.log("WARNING: ADMIN_PASSWORD is not set in Render. Admin actions are disabled.");

const sha = (s) => crypto.createHash("sha256").update(String(s == null ? "" : s)).digest();
const fails = new Map(); // wrong-password counter per visitor address

// Returns true only if the request carries the right admin password.
// After 10 wrong tries from one address, that address is blocked for 15 minutes.
function isAdmin(req, res) {
  const ip = req.ip || "unknown";
  const now = Date.now();
  if (fails.size > 5000) fails.clear();
  let f = fails.get(ip);
  if (f && f.reset < now) { fails.delete(ip); f = null; }
  if (f && f.count >= 10) {
    res.status(429).json({ error: "Too many wrong passwords. Try again in 15 minutes." });
    return false;
  }
  const ok = ADMIN_PASSWORD && crypto.timingSafeEqual(sha(req.body && req.body.password), sha(ADMIN_PASSWORD));
  if (!ok) {
    fails.set(ip, { count: (f ? f.count : 0) + 1, reset: f ? f.reset : now + 15 * 60 * 1000 });
    res.status(401).json({ error: "Wrong password" });
    return false;
  }
  fails.delete(ip);
  return true;
}

mongoose
  .connect(process.env.MONGO_URL)
  .then(() => console.log("Database connected"))
  .catch((e) => console.log("Database error:", e.message));

const Video = mongoose.model(
  "Video",
  new mongoose.Schema(
    {
      title: String, type: String, genre: String, year: String, description: String,
      file: String, // video link (Cloudinary), optional
      poster: String, // poster link (Cloudinary)
      watch: String, // YouTube embed link, optional
      reel: String, // Instagram reel preview (embed link), optional
      mega: String, // MEGA download link, optional
      gdrive: String, // Google Drive download link, optional
      telegram: String, // Telegram download link, optional
      diskwala: String, // Diskwala download link, optional
      download: String, // older MEGA/Drive link from the first version, still supported
      reviews: [{ name: String, rating: Number, text: String }],
    },
    { toJSON: { virtuals: true } }
  )
);

function host(u) {
  try {
    const x = new URL(u);
    if (x.protocol !== "https:") return "";
    return x.hostname.replace(/^www\.|^m\./, "");
  } catch (e) {
    return "";
  }
}

// Turn any normal YouTube link into an embed link. Returns "" if it is not a YouTube link.
function ytEmbed(u) {
  try {
    const x = new URL(u);
    const h = x.hostname.replace(/^www\.|^m\./, "");
    let id = "";
    if (h === "youtu.be") id = x.pathname.slice(1).split("/")[0];
    else if (h === "youtube.com" || h === "youtube-nocookie.com") {
      if (x.pathname === "/watch") id = x.searchParams.get("v") || "";
      else {
        const m = x.pathname.match(/^\/(embed|shorts|live)\/([^/?]+)/);
        if (m) id = m[2];
      }
    }
    return /^[\w-]{11}$/.test(id) ? "https://www.youtube.com/embed/" + id : "";
  } catch (e) {
    return "";
  }
}

// Turn an Instagram reel/post link into an embed link. Returns "" if it is not one.
function igEmbed(u) {
  try {
    if (host(u) !== "instagram.com") return "";
    const m = new URL(u).pathname.match(/^\/(?:[\w.]+\/)?(reel|reels|p|tv)\/([\w-]+)/);
    if (!m) return "";
    return "https://www.instagram.com/" + (m[1] === "reels" ? "reel" : m[1]) + "/" + m[2] + "/embed";
  } catch (e) {
    return "";
  }
}

const okMega = (u) => ["mega.nz", "mega.io"].includes(host(u));
const okDrive = (u) => host(u) === "drive.google.com";
const okTelegram = (u) => ["t.me", "telegram.me", "telegram.dog"].includes(host(u));
const okDiskwala = (u) => host(u) === "diskwala.com";

// Check the link fields of a request. Returns { error } or the cleaned links.
function readLinks(b) {
  const s = (k) => String(b[k] || "").trim();
  const mega = s("mega"), gdrive = s("gdrive"), telegram = s("telegram"), diskwala = s("diskwala");
  const watchRaw = s("watch"), reelRaw = s("reel");
  if (mega && !okMega(mega)) return { error: "MEGA link must start with https://mega.nz/..." };
  if (gdrive && !okDrive(gdrive)) return { error: "Google Drive link must start with https://drive.google.com/..." };
  if (telegram && !okTelegram(telegram)) return { error: "Telegram link must start with https://t.me/..." };
  if (diskwala && !okDiskwala(diskwala)) return { error: "Diskwala link must start with https://diskwala.com/..." };
  const watch = watchRaw ? ytEmbed(watchRaw) : "";
  if (watchRaw && !watch) return { error: "Watch link must be a YouTube link" };
  const reel = reelRaw ? igEmbed(reelRaw) : "";
  if (reelRaw && !reel) return { error: "Preview link must be an Instagram reel link" };
  return { mega, gdrive, telegram, diskwala, watch, reel };
}

const anyLink = (l) => !!(l.mega || l.gdrive || l.telegram || l.diskwala || l.watch || l.reel);

// The MEGA / Drive link of a title, including links saved by the older version
const megaOf = (v) => v.mega || (v.download && okMega(v.download) ? v.download : "");
const driveOf = (v) => v.gdrive || (v.download && okDrive(v.download) ? v.download : "");

const app = express();
app.set("trust proxy", 1); // Render sits in front of the site, so this gives each visitor's real address
app.use(express.json());
app.use(express.static("public"));

// Admin login check: the admin page calls this before showing the upload, edit and delete tools
app.post("/login", (req, res) => {
  if (!isAdmin(req, res)) return;
  res.json({ ok: true });
});

// Admin step 1: check password, give the browser a signed permission to upload to Cloudinary
app.post("/sign", (req, res) => {
  if (!isAdmin(req, res)) return;
  const c = cloudinary.config();
  const timestamp = Math.round(Date.now() / 1000);
  const signature = cloudinary.utils.api_sign_request({ timestamp }, c.api_secret);
  res.json({ timestamp, signature, api_key: c.api_key, cloud_name: c.cloud_name });
});

// Admin step 2: save the movie details.
// A title can have an uploaded video, MEGA link, Google Drive link, YouTube link, Instagram preview, or any mix.
app.post("/add", async (req, res) => {
  const b = req.body;
  if (!isAdmin(req, res)) return;
  if (!String(b.title || "").trim()) return res.status(400).json({ error: "Title is required" });

  const file = String(b.file || "").trim();
  if (file && !file.startsWith("https://res.cloudinary.com/"))
    return res.status(400).json({ error: "Invalid video file link" });

  const l = readLinks(b);
  if (l.error) return res.status(400).json({ error: l.error });
  if (!file && !anyLink(l))
    return res.status(400).json({ error: "Add a video file or at least one link" });

  await Video.create({
    title: b.title, type: b.type, genre: b.genre, year: b.year,
    description: b.description, file, poster: b.poster || "",
    mega: l.mega, gdrive: l.gdrive, telegram: l.telegram, diskwala: l.diskwala,
    watch: l.watch, reel: l.reel,
  });
  res.json({ ok: true });
});

// Admin: change the links of an existing title
app.post("/update/:id", async (req, res) => {
  const b = req.body;
  if (!isAdmin(req, res)) return;
  const v = await Video.findById(req.params.id).catch(() => null);
  if (!v) return res.status(404).json({ error: "Title not found" });

  const l = readLinks(b);
  if (l.error) return res.status(400).json({ error: l.error });
  if (!v.file && !anyLink(l))
    return res.status(400).json({ error: "A title needs at least one link or video" });

  v.mega = l.mega;
  v.gdrive = l.gdrive;
  v.telegram = l.telegram;
  v.diskwala = l.diskwala;
  v.watch = l.watch;
  v.reel = l.reel;
  v.download = ""; // old single link is now held in mega / gdrive
  await v.save();
  res.json({ ok: true });
});

// Work out the Cloudinary public id from a Cloudinary link (used to clean up files after a delete)
function cloudinaryId(u) {
  try {
    const m = new URL(u).pathname.match(/\/upload\/(?:v\d+\/)?(.+)\.[^./]+$/);
    return m ? decodeURIComponent(m[1]) : "";
  } catch (e) {
    return "";
  }
}

// Admin: delete a title (and, if possible, its Cloudinary video and poster)
app.post("/delete/:id", async (req, res) => {
  if (!isAdmin(req, res)) return;
  const v = await Video.findById(req.params.id).catch(() => null);
  if (!v) return res.status(404).json({ error: "Title not found" });
  await Video.deleteOne({ _id: v._id });
  // best effort: failing to remove the old files does not undo the delete
  try {
    const vid = v.file && cloudinaryId(v.file);
    if (vid) await cloudinary.uploader.destroy(vid, { resource_type: "video" });
    const img = v.poster && cloudinaryId(v.poster);
    if (img) await cloudinary.uploader.destroy(img, { resource_type: "image" });
  } catch (e) {
    console.log("Cloudinary cleanup skipped:", e.message);
  }
  res.json({ ok: true });
});

// Everyone: list titles
app.get("/videos", async (req, res) => res.json(await Video.find().sort({ _id: -1 })));

// Everyone: download. ?src=mega|drive|telegram|diskwala|file picks the source; otherwise the first one the title has.
app.get("/download/:id", async (req, res) => {
  const v = await Video.findById(req.params.id).catch(() => null);
  if (!v) return res.status(404).send("Not found");
  const links = {
    mega: megaOf(v),
    drive: driveOf(v),
    telegram: v.telegram || "",
    diskwala: v.diskwala || "",
    file: v.file ? v.file.replace("/upload/", "/upload/fl_attachment/") : "",
  };
  const src = String(req.query.src || "");
  const picked = Object.prototype.hasOwnProperty.call(links, src) ? links[src] : "";
  const link = picked || links.mega || links.drive || links.telegram || links.diskwala || links.file;
  if (!link) return res.status(404).send("No download for this title");
  res.redirect(link);
});

// Everyone: rate + review
app.post("/review/:id", async (req, res) => {
  const { name, rating, text } = req.body;
  const v = await Video.findById(req.params.id).catch(() => null);
  if (!v || !name || !(rating >= 1 && rating <= 5)) return res.status(400).send("Bad review");
  v.reviews.push({ name: name.slice(0, 40), rating: Number(rating), text: (text || "").slice(0, 500) });
  await v.save();
  res.json(v);
});

app.listen(process.env.PORT || 3000, () => console.log("CineXCrazyy is running"));
