require("dotenv").config();
const express = require("express");
const axios = require("axios");
const querystring = require("querystring");
const path = require("path");
const session = require("express-session");

const app = express();
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

// Session setup
app.use(
  session({
    secret: "super-secret-key",
    resave: false,
    saveUninitialized: true,
    cookie: { maxAge: 3600000 },
  })
);

const PORT = 3000;
const CLIENT_ID = process.env.SPOTIFY_CLIENT_ID;
const CLIENT_SECRET = process.env.SPOTIFY_CLIENT_SECRET;
const REDIRECT_URI = process.env.SPOTIFY_REDIRECT_URI;
const YT_API_KEY = process.env.YT_API_KEY;

// Serve static files
app.use(express.static(path.join(__dirname, "public")));

// Helper: clean YouTube title
function cleanTitle(title) {
  return title
    .replace(/\(.*\)|\[.*\]|HD|Lyrics|Official Video|Video Clip/gi, "")
    .replace(/ft\.?/gi, "")
    .trim();
}

// Helper: string similarity (basic)
function similarity(s1, s2) {
  s1 = s1.toLowerCase();
  s2 = s2.toLowerCase();
  let longer = s1.length > s2.length ? s1 : s2;
  let shorter = s1.length > s2.length ? s2 : s1;
  let longerLength = longer.length;
  if (longerLength === 0) return 1.0;
  return (longerLength - editDistance(longer, shorter)) / parseFloat(longerLength);
}

function editDistance(s1, s2) {
  const costs = [];
  for (let i = 0; i <= s1.length; i++) {
    let lastValue = i;
    for (let j = 0; j <= s2.length; j++) {
      if (i === 0) costs[j] = j;
      else {
        if (j > 0) {
          let newValue = costs[j - 1];
          if (s1[i - 1] !== s2[j - 1]) newValue = Math.min(Math.min(newValue, lastValue), costs[j]) + 1;
          costs[j - 1] = lastValue;
          lastValue = newValue;
        }
      }
    }
    if (i > 0) costs[s2.length] = lastValue;
  }
  return costs[s2.length];
}

// Spotify login route
app.get("/login", (req, res) => {
  const scope =
    "user-read-private user-read-email playlist-modify-private playlist-modify-public";

  const authUrl =
    "https://accounts.spotify.com/authorize?" +
    querystring.stringify({
      response_type: "code",
      client_id: CLIENT_ID,
      scope: scope,
      redirect_uri: REDIRECT_URI,
    });

  res.redirect(authUrl);
});

// Spotify callback
app.get("/callback", async (req, res) => {
  const code = req.query.code || null;
  if (!code) return res.status(400).send("❌ No code returned from Spotify");

  try {
    const response = await axios.post(
      "https://accounts.spotify.com/api/token",
      querystring.stringify({
        grant_type: "authorization_code",
        code: code,
        redirect_uri: REDIRECT_URI,
      }),
      {
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Authorization:
            "Basic " + Buffer.from(CLIENT_ID + ":" + CLIENT_SECRET).toString("base64"),
        },
      }
    );

    req.session.access_token = response.data.access_token;
    req.session.refresh_token = response.data.refresh_token;

    res.redirect("/success");
  } catch (error) {
    console.error(error.response?.data || error.message);
    res.status(500).send("Error getting tokens from Spotify");
  }
});

// Success page with input form
app.get("/success", (req, res) => {
  if (!req.session.access_token) return res.redirect("/login");

  res.send(`
    <h2>Spotify connected ✅</h2>
    <form action="/convert" method="POST">
      <label for="yt">Enter YouTube Playlist URL:</label>
      <input type="text" id="yt" name="ytUrl" required style="width:400px" />
      <button type="submit">Convert</button>
    </form>
    <br/>
    <a href="/logout"><button>Logout Spotify</button></a>
  `);
});

// Logout route
app.get("/logout", (req, res) => {
  req.session.destroy(err => {
    if (err) return res.send("Error logging out");
    res.clearCookie("connect.sid");
    res.send(`
      <h2>Spotify disconnected ✅</h2>
      <a href="/login">Login again</a>
    `);
  });
});

// Convert YouTube playlist to Spotify playlist
app.post("/convert", async (req, res) => {
  if (!req.session.access_token) return res.redirect("/login");

  const ytUrl = req.body.ytUrl;
  if (!ytUrl) return res.status(400).send("❌ No YouTube link provided!");

  try {
    // Extract playlist ID
    const urlParams = new URLSearchParams(ytUrl.split("?")[1]);
    const playlistId = urlParams.get("list");
    if (!playlistId) return res.status(400).send("❌ Invalid YouTube playlist URL");

    // Fetch video titles
    let videos = [];
    let nextPageToken = "";
    do {
      const ytRes = await axios.get("https://www.googleapis.com/youtube/v3/playlistItems", {
        params: {
          part: "snippet",
          maxResults: 50,
          playlistId,
          key: YT_API_KEY,
          pageToken: nextPageToken,
        },
      });

      ytRes.data.items.forEach(item => {
        const title = cleanTitle(item.snippet.title);
        videos.push(title);
      });
      nextPageToken = ytRes.data.nextPageToken;
    } while (nextPageToken);

    // Create Spotify playlist
    const meRes = await axios.get("https://api.spotify.com/v1/me", {
      headers: { Authorization: "Bearer " + req.session.access_token },
    });

    const userId = meRes.data.id;

    const playlistRes = await axios.post(
      `https://api.spotify.com/v1/users/${userId}/playlists`,
      {
        name: `YT → Spotify Playlist`,
        description: `Converted from YouTube`,
        public: false,
      },
      { headers: { Authorization: "Bearer " + req.session.access_token } }
    );

    const spotifyPlaylistId = playlistRes.data.id;

    // Search each song on Spotify with similarity check
    const trackUris = [];
    for (let title of videos) {
      const searchRes = await axios.get("https://api.spotify.com/v1/search", {
        headers: { Authorization: "Bearer " + req.session.access_token },
        params: { q: title, type: "track", limit: 5 },
      });

      const items = searchRes.data.tracks.items;
      if (items.length === 0) continue;

      // pick the best match by similarity
      let bestMatch = items[0];
      let bestScore = similarity(title, bestMatch.name);
      for (let item of items) {
        let score = similarity(title, item.name);
        if (score > bestScore) {
          bestScore = score;
          bestMatch = item;
        }
      }

      // add if similarity > 0.4 (avoid wrong matches)
      if (bestScore > 0.4) trackUris.push(bestMatch.uri);
    }

    // Add tracks to Spotify playlist
    for (let i = 0; i < trackUris.length; i += 100) {
      const uris = trackUris.slice(i, i + 100);
      await axios.post(
        `https://api.spotify.com/v1/playlists/${spotifyPlaylistId}/tracks`,
        { uris },
        { headers: { Authorization: "Bearer " + req.session.access_token } }
      );
    }

    res.send(`
      <h3>✅ Playlist Created on Spotify!</h3>
      <a href="https://open.spotify.com/playlist/${spotifyPlaylistId}" target="_blank">Open Playlist</a>
      <p>Found ${trackUris.length}/${videos.length} tracks.</p>
      <br/>
      <a href="/logout"><button>Logout Spotify</button></a>
    `);

  } catch (err) {
    console.error(err.response?.data || err.message);
    res.status(500).send("Error converting playlist");
  }
});

// Start server
app.listen(PORT, () => {
  console.log(`🚀 Server running at http://127.0.0.1:${PORT}`);
});
