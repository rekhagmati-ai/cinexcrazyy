const express = require("express");
const multer = require("multer");
const mongoose = require("mongoose");
const os = require("os");
const fs = require("fs");
const cloudinary = require("cloudinary").v2; // reads CLOUDINARY_URL automatically

// These 3 values come from Render "Environment Variables" (never write secrets in code)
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
      file: String, // video link (Cloudinary)
      poster: String, // poster link (Cloudinary)
      reviews: [{ name: String, rating: Number, text: String }],
    },
    { toJSON: { virtuals: true } }
  )
);

const app = express();
app.use(express.json());
app.use(express.static("public"));
const upload = multer({ dest: os.tmpdir() }); // temporary folder only

// Admin: upload movie / episode
app.post(
  "/upload",
  upload.fields([{ name: "video", maxCount: 1 }, { name: "poster", maxCount: 1 }]),
  async (req, res) => {
    const files = req.files || {};
    const cleanup = () => Object.values(files).flat().forEach((f) => fs.unlink(f.path, () => {}));
    try {
      if (req.body.password !== ADMIN_PASSWORD || !files.video) {
        cleanup();
        return res.status(401).send("Wrong password or no video selected");
      }
      const videoPath = files.video[0].path;
      const isBig = files.video[0].size > 90 * 1024 * 1024; // 90 MB
      const video = isBig
        ? await cloudinary.uploader.upload_large(videoPath, { resource_type: "video", chunk_size: 20000000 })
        : await cloudinary.uploader.upload(videoPath, { resource_type: "video" });
      let poster = "";
      if (files.poster) poster = (await cloudinary.uploader.upload(files.poster[0].path)).secure_url;

      await Video.create({
        title: req.body.title, type: req.body.type, genre: req.body.genre,
        year: req.body.year, description: req.body.description,
        file: video.secure_url, poster,
      });
      cleanup();
      res.redirect("/");
    } catch (e) {
      cleanup();
      console.log("Upload error:", e);
      res.status(500).send("Upload failed: " + (e.message || "") + " | code: " + (e.http_code || ""));
    }
  }
);

// Everyone: list titles
app.get("/videos", async (req, res) => res.json(await Video.find().sort({ _id: -1 })));

// Everyone: download
app.get("/download/:id", async (req, res) => {
  const v = await Video.findById(req.params.id).catch(() => null);
  if (!v) return res.status(404).send("Not found");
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

// TEMPORARY: open /test?p=YOUR_ADMIN_PASSWORD to check the Cloudinary connection
app.get("/test", async (req, res) => {
  if (req.query.p !== ADMIN_PASSWORD) return res.status(401).send("Wrong password");
  const c = cloudinary.config();
  const err = (e) => ({ message: e.message, http_code: e.http_code });
  const out = { cloud_name: c.cloud_name, api_key: c.api_key, secret_length: (c.api_secret || "").length };
  try { out.ping = await cloudinary.api.ping(); } catch (e) { out.ping_error = err(e); }
  try {
    const tiny = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
    const r = await cloudinary.uploader.upload(tiny, { resource_type: "image" });
    out.test_upload = "OK " + r.secure_url;
  } catch (e) { out.upload_error = err(e); }
  res.json(out);
});

app.listen(process.env.PORT || 3000, () => console.log("CineXCrazyy is running"));
