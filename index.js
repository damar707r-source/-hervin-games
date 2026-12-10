
const {
  Client,
  GatewayIntentBits,
  Partials,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  AttachmentBuilder,
  PermissionsBitField
} = require("discord.js");

const { createCanvas } = require("@napi-rs/canvas");
const GIFEncoder = require("gifencoder");

const TOKEN = process.env.DISCORD_TOKEN;

if (!TOKEN) {
  console.error("DISCORD_TOKEN is missing!");
  process.exit(1);
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers
  ],
  partials: [Partials.Channel]
});

const games = new Map();

const MAX_PLAYERS = 20;
const LOBBY_SECONDS = 60;

const COLORS = {
  black: 0x080808,
  dark: 0x171717,
  white: 0xffffff,
  gray: 0x999999,
  red: 0x333333,
  green: 0x222222
};

function makeId() {
  return Math.random().toString(36).slice(2, 9);
}

function getGame(channelId) {
  return games.get(channelId);
}

function isManager(member) {
  return member?.permissions?.has(
    PermissionsBitField.Flags.ManageGuild
  );
}

function clearGameTimer(game) {
  if (game?.timer) {
    clearTimeout(game.timer);
    game.timer = null;
  }
}

function playerName(player) {
  return player.username || player.id;
}

async function replyPrivate(interaction, content, components = []) {
  const payload = {
    content,
    components,
    ephemeral: true
  };

  if (interaction.deferred || interaction.replied) {
    return interaction.followUp(payload).catch(() => {});
  }

  return interaction.reply(payload).catch(() => {});
}

function playerSelect(customId, players, placeholder) {
  const options = players.slice(0, 25).map(player => ({
    label: playerName(player).slice(0, 100),
    value: player.id,
    description: `اللاعب: ${playerName(player)}`.slice(0, 100)
  }));

  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(customId)
      .setPlaceholder(placeholder)
      .setMinValues(1)
      .setMaxValues(1)
      .addOptions(options)
  );
}

// =====================================
// ROULETTE LOBBY
// =====================================

function rouletteLobbyEmbed(game) {
  const players = game.players
    .map((p, i) => `${i + 1}. <@${p.id}>`)
    .join("\n") || "لا يوجد لاعبون حتى الآن";

  return new EmbedBuilder()
    .setColor(COLORS.dark)
    .setTitle("🎡 HERVIN ROULETTE")
    .setDescription(
      "العجلة تختار لاعبًا ليكون المتحكم في الجولة.\n" +
      "المتحكم يختار بنفسه اللاعب الذي سيتم إقصاؤه.\n\n" +
      `**المشاركون (${game.players.length}/${MAX_PLAYERS}):**\n${players}\n\n` +
      `**التسجيل:** ${game.closed ? "مغلق" : "مفتوح"}`
    )
    .setFooter({ text: "HERVIN GAMES • Roulette" });
}

function rouletteLobbyRows(game) {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`r:join:${game.channelId}`)
        .setLabel("دخول اللعبة")
        .setEmoji("➕")
        .setStyle(ButtonStyle.Success)
        .setDisabled(game.closed),

      new ButtonBuilder()
        .setCustomId(`r:leave:${game.channelId}`)
        .setLabel("خروج")
        .setEmoji("🚪")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(game.closed),

      new ButtonBuilder()
        .setCustomId(`r:start:${game.channelId}`)
        .setLabel("بدء الروليت")
        .setEmoji("🎡")
        .setStyle(ButtonStyle.Primary)
    )
  ];
}

async function refreshLobby(game) {
  if (!game.message) return;

  const embed = rouletteLobbyEmbed(game);
  embed.setImage("attachment://countdown.gif");

  await game.message.edit({
    embeds: [embed],
    components: rouletteLobbyRows(game)
  }).catch(() => {});
}

// =====================================
// COUNTDOWN GIF
// =====================================

async function makeCountdownGif() {
  const width = 600;
  const height = 180;

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");

  const encoder = new GIFEncoder(width, height);
  const chunks = [];

  const stream = encoder.createReadStream();

  stream.on("data", chunk => chunks.push(chunk));

  const finished = new Promise((resolve, reject) => {
    stream.on("end", () => resolve(Buffer.concat(chunks)));
    stream.on("error", reject);
  });

  encoder.start();
  encoder.setRepeat(0);
  encoder.setDelay(1000);
  encoder.setQuality(10);

  for (let seconds = 60; seconds >= 0; seconds--) {
    ctx.fillStyle = "#080808";
    ctx.fillRect(0, 0, width, height);

    ctx.beginPath();
    ctx.arc(300, 90, 70, 0, Math.PI * 2);
    ctx.fillStyle = "#171717";
    ctx.fill();

    ctx.lineWidth = 8;
    ctx.strokeStyle = "#ffffff";

    ctx.beginPath();
    ctx.arc(
      300,
      90,
      70,
      -Math.PI / 2,
      -Math.PI / 2 + (seconds / 60) * Math.PI * 2
    );
    ctx.stroke();

    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 58px Arial";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(seconds), 300, 90);
  }

  encoder.finish();

  return finished;
}

// =====================================
// CREATE ROULETTE LOBBY
// =====================================

async function createLobby(message) {
  const channelId = message.channel.id;

  if (games.has(channelId)) {
    return message.reply("⚠️ توجد لعبة روليت نشطة في هذا الروم بالفعل");
  }

  const game = {
    id: makeId(),
    type: "roulette",
    channelId,
    guildId: message.guild.id,
    hostId: message.author.id,
    players: [],
    alive: [],
    closed: false,
    started: false,
    ended: false,
    waitingForChoice: false,
    processing: false,
    controllerId: null,
    message: null,
    wheelMessage: null,
    timer: null,
    channel: message.channel
  };

  games.set(channelId, game);

  try {
    const gif = await makeCountdownGif();

    const attachment = new AttachmentBuilder(gif, {
      name: "countdown.gif"
    });

    const embed = rouletteLobbyEmbed(game);
    embed.setImage("attachment://countdown.gif");

    game.message = await message.channel.send({
      embeds: [embed],
      files: [attachment],
      components: rouletteLobbyRows(game)
    });

    game.timer = setTimeout(async () => {
      if (game.started || game.ended) return;

      game.closed = true;
      await refreshLobby(game);

      await message.channel.send(
        "⏰ انتهى وقت التسجيل في الروليت"
      );

      if (!game.started && !game.ended) {
        games.delete(channelId);
      }
    }, LOBBY_SECONDS * 1000);

  } catch (error) {
    console.error("Create lobby error:", error);
    games.delete(channelId);

    await message.reply(
      "تعذر إنشاء الروليت، تحقق من سجل التشغيل"
    ).catch(() => {});
  }
}

// =====================================
// ROULETTE WHEEL GIF
// =====================================

async function makeWheelGif(players, winnerId) {
  const width = 600;
  const height = 600;

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");

  const encoder = new GIFEncoder(width, height);
  const chunks = [];

  const stream = encoder.createReadStream();

  stream.on("data", chunk => chunks.push(chunk));

  const finished = new Promise((resolve, reject) => {
    stream.on("end", () => resolve(Buffer.concat(chunks)));
    stream.on("error", reject);
  });

  const winnerIndex = players.findIndex(p => p.id === winnerId);
  const slice = (Math.PI * 2) / players.length;

  const finalAngle =
    -Math.PI / 2 -
    (winnerIndex * slice + slice / 2) +
    Math.PI * 2 * 5;

  encoder.start();
  encoder.setRepeat(0);
  encoder.setDelay(120);
  encoder.setQuality(10);

  for (let frame = 0; frame < 35; frame++) {
    const progress = frame / 34;
    const eased = 1 - Math.pow(1 - progress, 3);
    const rotation = finalAngle * eased;

    ctx.fillStyle = "#080808";
    ctx.fillRect(0, 0, width, height);

    ctx.save();
    ctx.translate(300, 300);
    ctx.rotate(rotation);

    for (let i = 0; i < players.length; i++) {
      const start = i * slice;
      const end = start + slice;

      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, 235, start, end);
      ctx.closePath();

      ctx.fillStyle = i % 2 === 0 ? "#ffffff" : "#171717";
      ctx.fill();

      ctx.strokeStyle = "#000000";
      ctx.lineWidth = 3;
      ctx.stroke();

      ctx.save();
      ctx.rotate(start + slice / 2);
      ctx.textAlign = "right";
      ctx.fillStyle = i % 2 === 0 ? "#000000" : "#ffffff";
      ctx.font = "bold 17px Arial";

      let name = playerName(players[i]);

      if (name.length > 14) {
        name = name.slice(0, 12) + "...";
      }

      ctx.fillText(name, 215, 6);
      ctx.restore();
    }

    // مركز العجلة
    ctx.beginPath();
    ctx.arc(0, 0, 48, 0, Math.PI * 2);
    ctx.fillStyle = "#080808";
    ctx.fill();

    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 5;
    ctx.stroke();

    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 18px Arial";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("HERVIN", 0, 0);

    ctx.restore();

    // مؤشر العجلة
    ctx.beginPath();
    ctx.moveTo(300, 35);
    ctx.lineTo(280, 5);
    ctx.lineTo(320, 5);
    ctx.closePath();

    ctx.fillStyle = "#ffffff";
    ctx.fill();
  }

  encoder.finish();

  return finished;
}

// =====================================
// START ROULETTE
// =====================================

async function startRoulette(interaction, game) {
  if (game.players.length < 2) {
    return replyPrivate(
      interaction,
      "❌ تحتاج الروليت إلى لاعبين على الأقل"
    );
  }

  clearGameTimer(game);

  game.started = true;
  game.closed = true;
  game.alive = game.players.map(player => player.id);
  game.channel = interaction.channel;

  await interaction.update({
    embeds: [
      new EmbedBuilder()
        .setColor(COLORS.black)
        .setTitle("🎡 بدأت الروليت")
        .setDescription(
          "العجلة ستختار المتحكم في كل جولة\n\n" +
          "المتحكم هو من يقرر اللاعب الذي سيتم إقصاؤه\n\n" +
          `**عدد المشاركين:** ${game.players.length}`
        )
    ],
    components: []
  });

  await spinRoulette(game);
}

// =====================================
// SPIN ROULETTE
// =====================================

async function spinRoulette(game) {
  if (game.ended || game.processing) return;

  const alivePlayers = game.players.filter(player =>
    game.alive.includes(player.id)
  );

  if (alivePlayers.length <= 1) {
    game.ended = true;
    game.waitingForChoice = false;
    clearGameTimer(game);

    const winner = alivePlayers[0];

    await game.channel.send({
      embeds: [
        new EmbedBuilder()
          .setColor(COLORS.white)
          .setTitle("🏆 انتهت الروليت!")
          .setDescription(
            winner
              ? `الفائز هو <@${winner.id}> 🎉`
              : "انتهت اللعبة دون فائز"
          )
      ]
    });

    games.delete(game.channelId);
    return;
  }

  const controller =
    alivePlayers[Math.floor(Math.random() * alivePlayers.length)];

  game.controllerId = controller.id;
  game.waitingForChoice = true;

  try {
    const gif = await makeWheelGif(alivePlayers, controller.id);

    const attachment = new AttachmentBuilder(gif, {
      name: "roulette-wheel.gif"
    });

    const embed = new EmbedBuilder()
      .setColor(COLORS.dark)
      .setTitle("🎡 عجلة HERVIN")
      .setDescription(
        "دارت العجلة وتوقفت عند:\n\n" +
        `🎯 **المتحكم:** <@${controller.id}>\n\n` +
        "المتحكم الآن يختار اللاعب الذي يريد إقصاءه"
      )
      .setImage("attachment://roulette-wheel.gif");

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`r:control:${game.channelId}`)
        .setLabel("اختيار اللاعب المطرود")
        .setEmoji("⚖️")
        .setStyle(ButtonStyle.Danger)
    );

    game.wheelMessage = await game.channel.send({
      embeds: [embed],
      files: [attachment],
      components: [row]
    });

  } catch (error) {
    console.error("Wheel error:", error);
    game.waitingForChoice = false;

    await game.channel.send(
      "حدث خطأ أثناء تشغيل العجلة، حاول بدء اللعبة من جديد"
    ).catch(() => {});
  }
}

// =====================================
// CONTROLLER SELECTION
// =====================================

async function openRouletteControl(interaction, game) {
  if (!game.started || game.ended || !game.waitingForChoice) {
    return replyPrivate(interaction, "لا توجد جولة اختيار نشطة الآن");
  }

  if (interaction.user.id !== game.controllerId) {
    return replyPrivate(
      interaction,
      "❌ العجلة لم تخترك متحكمًا في هذه الجولة"
    );
  }

  const targets = game.players.filter(player =>
    game.alive.includes(player.id) &&
    player.id !== game.controllerId
  );

  if (!targets.length) {
    return replyPrivate(interaction, "لا يوجد لاعبون متاحون للإقصاء");
  }

  return replyPrivate(
    interaction,
    "🎯 اختر اللاعب الذي تريد إقصاءه:",
    [
      playerSelect(
        `r:eliminate:${game.channelId}`,
        targets,
        "اختر اللاعب المطرود"
      )
    ]
  );
}

// =====================================
// ELIMINATE PLAYER
// =====================================

async function eliminateRoulettePlayer(interaction, game) {
  if (
    !game.waitingForChoice ||
    interaction.user.id !== game.controllerId ||
    game.processing
  ) {
    return replyPrivate(interaction, "❌ لا تملك صلاحية الاختيار");
  }

  const targetId = interaction.values[0];

  if (
    !game.alive.includes(targetId) ||
    targetId === game.controllerId
  ) {
    return replyPrivate(interaction, "هذا اللاعب غير متاح للاختيار");
  }

  game.processing = true;
  game.waitingForChoice = false;
  game.alive = game.alive.filter(id => id !== targetId);

  await interaction.update({
    content: `✅ تم اختيار <@${targetId}> للإقصاء`,
    components: []
  });

  if (game.wheelMessage) {
    await game.wheelMessage.edit({
      components: []
    }).catch(() => {});
  }

  await game.channel.send({
    embeds: [
      new EmbedBuilder()
        .setColor(COLORS.red)
        .setTitle("🚪 تم إقصاء لاعب")
        .setDescription(
          `المتحكم <@${game.controllerId}> اختار إقصاء <@${targetId}>`
        )
    ]
  });

  game.processing = false;

  await spinRoulette(game);
}

// =====================================
// INTERACTION HANDLER
// =====================================

client.on("interactionCreate", async interaction => {
  try {
    if (!interaction.isButton() && !interaction.isStringSelectMenu()) {
      return;
    }

    const parts = interaction.customId.split(":");
    const type = parts[0];
    const action = parts[1];
    const channelId = parts[2];

    if (type !== "r") return;

    const game = getGame(channelId);

    if (!game || game.type !== "roulette") {
      return replyPrivate(interaction, "انتهت اللعبة أو لم تعد موجودة");
    }

    // =================================
    // ROULETTE BUTTONS
    // =================================

    if (interaction.isButton()) {

      if (action === "join") {
        if (game.started || game.closed) {
          return replyPrivate(interaction, "التسجيل مغلق");
        }

        if (game.players.some(p => p.id === interaction.user.id)) {
          return replyPrivate(interaction, "أنت مسجل بالفعل");
        }

        if (game.players.length >= MAX_PLAYERS) {
          return replyPrivate(
            interaction,
            "اكتمل العدد، الحد الأعلى 20 لاعبًا"
          );
        }

        game.players.push({
          id: interaction.user.id,
          username: interaction.user.username
        });

        await refreshLobby(game);

        return replyPrivate(interaction, "✅ دخلت الروليت");
      }

      if (action === "leave") {
        if (game.started) {
          return replyPrivate(
            interaction,
            "لا يمكنك الخروج بعد بدء اللعبة"
          );
        }

        const before = game.players.length;

        game.players = game.players.filter(p =>
          p.id !== interaction.user.id
        );

        if (before === game.players.length) {
          return replyPrivate(interaction, "أنت غير مسجل");
        }

        await refreshLobby(game);

        return replyPrivate(
          interaction,
          "تم إخراجك من قائمة المشاركين"
        );
      }

      if (action === "start") {
        const allowed =
          interaction.user.id === game.hostId ||
          isManager(interaction.member);

        if (!allowed) {
          return replyPrivate(
            interaction,
            "❌ بدء الروليت متاح لمنشئ اللعبة أو للإدارة فقط"
          );
        }

        if (game.started || game.ended) {
          return replyPrivate(interaction, "الروليت بدأت بالفعل");
        }

        return startRoulette(interaction, game);
      }

      if (action === "control") {
        return openRouletteControl(interaction, game);
      }
    }

    // =================================
    // ROULETTE SELECT MENU
    // =================================

    if (interaction.isStringSelectMenu()) {
      if (action === "eliminate") {
        return eliminateRoulettePlayer(interaction, game);
      }
    }

  } catch (error) {
    console.error("Interaction error:", error);

    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply({
        content: "حدث خطأ أثناء تنفيذ طلبك، حاول مرة أخرى",
        ephemeral: true
      }).catch(() => {});
    }
  }
});

// =====================================
// MESSAGE COMMAND
// =====================================

client.on("messageCreate", async message => {
  try {
    if (message.author.bot || !message.guild) return;

    const command = message.content.trim().toLowerCase();

    if (command === "روليت") {
      return createLobby(message);
    }

  } catch (error) {
    console.error("Message error:", error);

    message.reply(
      "حدث خطأ أثناء إنشاء الروليت"
    ).catch(() => {});
  }
});

// =====================================
// READY
// =====================================

client.once("ready", () => {
  console.log("--------------------------------");
  console.log("HERVIN ROULETTE IS ONLINE");
  console.log(`Logged in as ${client.user.tag}`);
  console.log("--------------------------------");

  client.user.setActivity("الروليت 🎡");
});

client.login(TOKEN);
