// Pixel-art heroine, drawn from her photo:
// long wavy dark-brown hair with a middle part, grey turtleneck,
// grey speckled tweed coat with arms crossed, dark trousers, boots.
const SPRITE = (() => {
  const PALETTE = {
    H: "#3b2218", // hair
    h: "#62392a", // hair highlight
    S: "#f2c9ab", // skin
    s: "#d9a588", // skin shadow
    E: "#2b1a14", // eyes (looking down)
    L: "#cf6b6b", // lips
    T: "#a3a3a6", // turtleneck
    C: "#56565a", // coat
    c: "#8e8e93", // coat speckle light
    K: "#2f2f33", // coat speckle dark
    P: "#26262e", // trousers
    B: "#1b1715", // boots
  };

  const BODY = [
    ".....HHHHHH.....",
    "....HHHhhHHH....",
    "...HHHHhHHHHH...",
    "...HHHSSSSSHHH..",
    "...HHSSSSSSSHH..",
    "...HHSESSSESHH..",
    "..HHHSSSSSSSHHH.",
    "..HHHSSSLLSSHHH.",
    "..HHHHsSSSsHHHH.",
    "..HHhHHTTTHHhHH.",
    ".HHHHCTTTTTCHHHH",
    ".HHhCcTTTTTcCHhH",
    ".HHHCcCKTKCcCHHH",
    ".HhCcCcCcCcCcHH.",
    ".HHCKcCcKcCcKHh.",
    "..HCcKcCcKcCcH..",
    "..hCcCcCcCcCcH..",
    "...CcCKcCcKcC...",
    "...CKcCcCcCKC...",
    "...CcCcCcCcCc...",
    "...KCcCKKcCcK...",
  ];
  const LEGS_A = [
    "....PPP..PPP....",
    "....PPP..PPP....",
    "....PPP..PPP....",
    "....BBB..BBB....",
    "...BBBB..BBBB...",
  ];
  const LEGS_B = [
    "....PPP..PPP....",
    "...PPP....PPP...",
    "...PPP....PPP...",
    "...BBB....BBB...",
    "..BBBB....BBBB..",
  ];

  const W = 16, H = BODY.length + LEGS_A.length;

  function draw(ctx, grid, scale, ox = 0, oy = 0) {
    grid.forEach((row, y) => {
      [...row].forEach((ch, x) => {
        if (ch === ".") return;
        ctx.fillStyle = PALETTE[ch];
        ctx.fillRect(ox + x * scale, oy + y * scale, scale, scale);
      });
    });
  }

  function toDataURL(frame, scale = 8) {
    const cv = document.createElement("canvas");
    cv.width = W * scale; cv.height = H * scale;
    draw(cv.getContext("2d"), frame, scale);
    return cv.toDataURL();
  }

  const frames = {
    idle: [...BODY, ...LEGS_A],
    walk: [...BODY, ...LEGS_B],
  };

  return {
    W, H, frames,
    url: { idle: toDataURL(frames.idle), walk: toDataURL(frames.walk) },
    drawOn(canvas) {
      const ctx = canvas.getContext("2d");
      const scale = Math.floor(Math.min(canvas.width / W, canvas.height / H));
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      draw(ctx, frames.idle, scale, (canvas.width - W * scale) / 2, canvas.height - H * scale);
    },
  };
})();
