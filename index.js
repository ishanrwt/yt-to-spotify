import express from "express";
import axios from "axios";
import dotenv from "dotenv";
import querystring from "querystring";

dotenv.config();
const app = express();


// ✅ Spotify Login Route
app.get("/login", (req, res) => {
  const scope = "user-read-private user-read-email"; // permissions
  const queryParams = querystring.stringify({
    client_id: process.env.SPOTIFY_CLIENT_ID,
    response_type: "code",
    redirect_uri: process.env.REDIRECT_URI,
    scope: scope,
  });
  res.redirect(`https://accounts.spotify.com/authorize?${queryParams}`);
});

// ✅ Spotify Callback Route
app.get("/callback", async (req, res) => {
  const code = req.query.code || null;

  try {
    const response = await axios.post(
      "https://accounts.spotify.com/api/token",
      querystring.stringify({
        grant_type: "authorization_code",
        code: code,
        redirect_uri: process.env.REDIRECT_URI,
      }),
      {
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Authorization:
            "Basic " +
            Buffer.from(
              process.env.SPOTIFY_CLIENT_ID +
                ":" +
                process.env.SPOTIFY_CLIENT_SECRET
            ).toString("base64"),
        },
      }
    );

    const { access_token, refresh_token } = response.data;

    res.json({
      access_token,
      refresh_token,
    });
  } catch (error) {
    console.error(error.response?.data || error.message);
    res.send("Error getting tokens");
  }
});

// ✅ Root Route
app.get("/", (req, res) => {
  res.send("Server is running! Go to /login to connect Spotify.");
});

app.listen(3000, () => {
  console.log("✅ Server running at http://127.0.0.1:3000");
});
