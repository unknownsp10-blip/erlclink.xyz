require("dotenv").config();

const express = require("express");
const axios = require("axios");
const session = require("express-session");
const fs = require("fs");

const app = express();

app.use(express.json());

app.use(
    session({
        secret: process.env.SESSION_SECRET,
        resave: false,
        saveUninitialized: false
    })
);

app.use(express.static("public"));

const DISCORD_LOGIN =
`https://discord.com/oauth2/authorize?client_id=${process.env.CLIENT_ID}&response_type=code&redirect_uri=${encodeURIComponent(process.env.REDIRECT_URI)}&scope=identify%20guilds`;

app.get("/login", (req, res) => {
    res.redirect(DISCORD_LOGIN);
});

app.get("/callback", async (req, res) => {

    try {

        const code = req.query.code;

        const params = new URLSearchParams({
            client_id: process.env.CLIENT_ID,
            client_secret: process.env.CLIENT_SECRET,
            grant_type: "authorization_code",
            code,
            redirect_uri: process.env.REDIRECT_URI
        });

        const tokenRes = await axios.post(
            "https://discord.com/api/oauth2/token",
            params,
            {
                headers:{
                    "Content-Type":
                    "application/x-www-form-urlencoded"
                }
            }
        );

        const accessToken =
            tokenRes.data.access_token;

        const userRes = await axios.get(
            "https://discord.com/api/users/@me",
            {
                headers:{
                    Authorization:
                    `Bearer ${accessToken}`
                }
            }
        );

        const guildRes = await axios.get(
            "https://discord.com/api/users/@me/guilds",
            {
                headers:{
                    Authorization:
                    `Bearer ${accessToken}`
                }
            }
        );

        const manageableGuilds =
            guildRes.data.filter(g =>
                g.owner ||
                (BigInt(g.permissions) & 32n)
            );

        req.session.user = userRes.data;
        req.session.guilds = manageableGuilds;
        req.session.accessToken = accessToken;

        res.redirect("/dashboard.html");

    } catch(err){

        console.error(err.response?.data || err);

        res.send("OAuth Error");
    }
});

app.get("/api/guilds", (req,res)=>{

    if(!req.session.guilds)
        return res.status(401).json([]);

    res.json(req.session.guilds);
});

app.post("/api/submit", async (req,res)=>{

    if(!req.session.guilds)
        return res.status(401).send("Login first");

    const {
        guildId,
        invite,
        description,
        tags
    } = req.body;

    const guild =
        req.session.guilds.find(
            g => g.id === guildId
        );

    if(!guild)
        return res.status(403)
        .send("Invalid guild");

    let guildDetails = guild;
    try {
        const detailRes = await axios.get(
            `https://discord.com/api/guilds/${guildId}`,
            {
                headers:{
                    Authorization:
                    `Bearer ${req.session.accessToken}`
                }
            }
        );
        guildDetails = detailRes.data;
    } catch(err) {
        console.log("Could not fetch guild details, using basic info");
    }

    const servers =
        JSON.parse(
            fs.readFileSync(
                "./servers.json"
            )
        );

    // Prevent duplicate submissions
    const alreadyListed = servers.find(s => s.guildId === guildDetails.id);
    if(alreadyListed)
        return res.status(409).send("Server already listed");

    servers.push({
        guildId: guildDetails.id,
        name: guildDetails.name,
        icon: guildDetails.icon,
        banner: guildDetails.banner,
        description,
        invite,
        tags: Array.isArray(tags) ? tags : (typeof tags === 'string' ? tags.split(',').map(t=>t.trim()).filter(Boolean) : []),
        clicks: 0
    });

    fs.writeFileSync(
        "./servers.json",
        JSON.stringify(servers, null, 2)
    );

    res.send("Server submitted!");
});

// IP click tracking -- { "ip:guildId": timestamp }
const clickLog = {};
const CLICK_COOLDOWN = 24 * 60 * 60 * 1000; // 24 hours in ms

// Track a join button click -- one click per IP per server per 24 hours
app.post("/api/click/:guildId", (req, res) => {

    const { guildId } = req.params;

    const ip = req.headers["x-forwarded-for"]?.split(",")[0].trim()
        || req.socket.remoteAddress;

    const key = `${ip}:${guildId}`;
    const now = Date.now();
    const lastClick = clickLog[key];

    if(lastClick && (now - lastClick) < CLICK_COOLDOWN)
        return res.status(429).json({ error: "Already counted" });

    clickLog[key] = now;

    const servers = JSON.parse(fs.readFileSync("./servers.json"));

    const server = servers.find(s => s.guildId === guildId);

    if(!server)
        return res.status(404).json({ error: "Server not found" });

    server.clicks = (server.clicks || 0) + 1;

    fs.writeFileSync(
        "./servers.json",
        JSON.stringify(servers, null, 2)
    );

    res.json({ clicks: server.clicks });
});

app.get("/api/servers", (req, res) => {

    const servers = JSON.parse(fs.readFileSync("./servers.json"));

    // Sort by click count descending
    const sorted = servers
        .map(s => ({ ...s, clicks: s.clicks || 0 }))
        .sort((a, b) => b.clicks - a.clicks);

    res.json(sorted);
});

app.listen(3000,()=>{
    console.log(
        "Running on port 3000"
    );
});