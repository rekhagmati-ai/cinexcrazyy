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

// Admin step 1: check password, give the browser a signed permission to upload to Cloudinary
app.post("/sign", (req, res) => {
  if (req.body.password !== ADMIN_PASSWORD) return res.status(401).json({ error: "Wrong password" });
  const c = cloudinary.config();
  const timestamp = Math.round(Date.now() / 1000);
  const signature = cloudinary.utils.api_sign_request({ timestamp }, c.api_secret);
  res.json({ timestamp, signature, api_key: c.api_key, cloud_name: c.cloud_name });
});

// Admin step 2: save the movie details (video is already on Cloudinary)
app.post("/add", async (req, res) => {
  const b = req.body;
  if (b.password !== ADMIN_PASSWORD || !String(b.file).startsWith("https://res.cloudinary.com/"))
    return res.status(401).json({ error: "Not allowed" });
  await Video.create({
    title: b.title, type: b.type, genre: b.genre, year: b.year,
    description: b.description, file: b.file, poster: b.poster || "",
  });
  res.json({ ok: true });
});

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

app.listen(process.env.PORT || 3000, () => console.log("CineXCrazyy is running"));
