const express = require("express");
const mongoose = require("mongoose");
const cloudinary = require("cloudinary").v2; // reads CLOUDINARY_URL automatically

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "change-me-123";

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
      download: String, // MEGA or Google Drive link, optional
      reviews: [{ name: String, rating: Number, text: String }],
    },
    { toJSON: { virtuals: true } }
  )
);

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

// Only allow download links from MEGA or Google Drive over https
function okDownload(u) {
  try {
    const x = new URL(u);
    const h = x.hostname.replace(/^www\./, "");
    return x.protocol === "https:" && ["mega.nz", "mega.io", "drive.google.com"].includes(h);
  } catch (e) {
    return false;
  }
}

const app = express();
app.use(express.json());
app.use(express.static("public"));

// Admin step 1: check password, give the browser a signed permission to upload to Cloudinary
app.post("/sign", (req, res) => {
  if (req.body.password !== ADMIN_PASSWORD) return res.status(401).json({ error: "Wrong password" });
  const c = cloudinary.config();
  const timestamp = Math.round(Date.now() / 1000);
  const signature = cloudinary.utils.api_sign_request({ timestamp }, c.api_secret);
  res.json({ timestamp, signature, api_key: c.api_key, cloud_name: c.cloud_name });
});

// Admin step 2: save the movie details.
// A title can have an uploaded video (file), a YouTube watch link, a MEGA/Drive download link, or any mix.
app.post("/add", async (req, res) => {
  const b = req.body;
  if (b.password !== ADMIN_PASSWORD) return res.status(401).json({ error: "Wrong password" });

  const file = String(b.file || "").trim();
  const watchRaw = String(b.watch || "").trim();
  const download = String(b.download || "").trim();

  if (!String(b.title || "").trim()) return res.status(400).json({ error: "Title is required" });
  if (file && !file.startsWith("https://res.cloudinary.com/"))
    return res.status(400).json({ error: "Invalid video file link" });

  const watch = watchRaw ? ytEmbed(watchRaw) : "";
  if (watchRaw && !watch) return res.status(400).json({ error: "Watch link must be a YouTube link" });
  if (download && !okDownload(download))
    return res.status(400).json({ error: "Download link must be a MEGA or Google Drive link" });
  if (!file && !watch && !download)
    return res.status(400).json({ error: "Add a video file, a YouTube link or a download link" });

  await Video.create({
    title: b.title, type: b.type, genre: b.genre, year: b.year,
    description: b.description, file, poster: b.poster || "", watch, download,
  });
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
  if (req.body.password !== ADMIN_PASSWORD) return res.status(401).json({ error: "Wrong password" });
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

// Everyone: download (MEGA/Drive link if the title has one, otherwise the uploaded file)
app.get("/download/:id", async (req, res) => {
  const v = await Video.findById(req.params.id).catch(() => null);
  if (!v) return res.status(404).send("Not found");
  if (v.download) return res.redirect(v.download);
  if (!v.file) return res.status(404).send("No download for this title");
  res.redirect(v.file.replace("/upload/", "/upload/fl_attachment/"));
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
