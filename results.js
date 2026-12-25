// Written by bench.mjs
export const RESULTS = {
 "hopeful": {
  "storms": 200000,
  "stormsBroken": 68636,
  "first5000": 1690,
  "one": {
   "tried": 163,
   "broken": 62,
   "kinds": {
    "repeated": 8,
    "lost": 42,
    "created": 6,
    "lied": 6
   }
  },
  "two": {
   "tried": 7272,
   "broken": 3998,
   "kinds": {
    "repeated": 490,
    "lost": 3008,
    "created": 326,
    "lied": 174
   }
  },
  "fewest": 1,
  "verdict": "lost",
  "link": "#d=hopeful&f=dup.2.20"
 },
 "stubborn": {
  "storms": 200000,
  "stormsBroken": 64499,
  "first5000": 1589,
  "one": {
   "tried": 163,
   "broken": 50,
   "kinds": {
    "repeated": 8,
    "lost": 24,
    "created": 18
   }
  },
  "two": {
   "tried": 8464,
   "broken": 4208,
   "kinds": {
    "repeated": 617,
    "lost": 2266,
    "created": 1325
   }
  },
  "fewest": 1,
  "verdict": "lost",
  "link": "#d=stubborn&f=dup.2.20"
 },
 "earlyyes": {
  "storms": 200000,
  "stormsBroken": 38424,
  "first5000": 978,
  "one": {
   "tried": 186,
   "broken": 84,
   "kinds": {
    "lied": 84
   }
  },
  "two": {
   "tried": 11576,
   "broken": 6248,
   "kinds": {
    "lost": 32,
    "lied": 6216
   }
  },
  "fewest": 0,
  "verdict": "lied",
  "link": "#d=earlyyes&case=closed"
 },
 "merchantfirst": {
  "storms": 200000,
  "stormsBroken": 39741,
  "first5000": 1026,
  "one": {
   "tried": 146,
   "broken": 55,
   "kinds": {
    "created": 55
   }
  },
  "two": {
   "tried": 6632,
   "broken": 2693,
   "kinds": {
    "created": 2693
   }
  },
  "fewest": 0,
  "verdict": "created",
  "link": "#d=merchantfirst&case=poor"
 },
 "freshkeys": {
  "storms": 200000,
  "stormsBroken": 55000,
  "first5000": 1337,
  "one": {
   "tried": 165,
   "broken": 38,
   "kinds": {
    "repeated": 8,
    "lost": 18,
    "created": 12
   }
  },
  "two": {
   "tried": 8669,
   "broken": 3630,
   "kinds": {
    "repeated": 664,
    "lost": 1976,
    "created": 990
   }
  },
  "fewest": 1,
  "verdict": "repeated",
  "link": "#d=freshkeys&f=dup.1.20"
 },
 "cachekeys": {
  "storms": 200000,
  "stormsBroken": 7493,
  "first5000": 179,
  "one": {
   "tried": 163,
   "broken": 9,
   "kinds": {
    "repeated": 1,
    "lost": 4,
    "created": 4
   }
  },
  "two": {
   "tried": 8218,
   "broken": 1033,
   "kinds": {
    "repeated": 70,
    "lost": 651,
    "created": 312
   }
  },
  "fewest": 1,
  "verdict": "lost",
  "link": "#d=cachekeys&f=dup.2.20"
 },
 "twostep": {
  "storms": 200000,
  "stormsBroken": 2502,
  "first5000": 69,
  "one": {
   "tried": 173,
   "broken": 12,
   "kinds": {
    "lost": 6,
    "created": 6
   }
  },
  "two": {
   "tried": 9546,
   "broken": 1179,
   "kinds": {
    "lost": 621,
    "created": 543,
    "repeated": 15
   }
  },
  "fewest": 1,
  "verdict": "lost",
  "link": "#d=twostep&f=delay.2.300"
 },
 "expiring": {
  "storms": 200000,
  "stormsBroken": 34569,
  "first5000": 847,
  "one": {
   "tried": 165,
   "broken": 19,
   "kinds": {
    "repeated": 5,
    "lost": 10,
    "created": 4
   }
  },
  "two": {
   "tried": 8631,
   "broken": 2475,
   "kinds": {
    "repeated": 433,
    "lost": 1738,
    "created": 304
   }
  },
  "fewest": 1,
  "verdict": "repeated",
  "link": "#d=expiring&f=drop.6"
 },
 "hold": {
  "storms": 200000,
  "stormsBroken": 41399,
  "first5000": 1010,
  "one": {
   "tried": 183,
   "broken": 25,
   "kinds": {
    "created": 25
   }
  },
  "two": {
   "tried": 10457,
   "broken": 2317,
   "kinds": {
    "created": 2317
   }
  },
  "fewest": 1,
  "verdict": "created",
  "link": "#d=hold&f=drop.3"
 },
 "refund": {
  "storms": 200000,
  "stormsBroken": 19245,
  "first5000": 485,
  "one": {
   "tried": 165,
   "broken": 6,
   "kinds": {
    "created": 6
   }
  },
  "two": {
   "tried": 8433,
   "broken": 542,
   "kinds": {
    "created": 518,
    "lost": 24
   }
  },
  "fewest": 1,
  "verdict": "created",
  "link": "#d=refund&f=drop.5"
 },
 "checkrefund": {
  "storms": 200000,
  "stormsBroken": 6508,
  "first5000": 158,
  "one": {
   "tried": 165,
   "broken": 2,
   "kinds": {
    "created": 2
   }
  },
  "two": {
   "tried": 8687,
   "broken": 229,
   "kinds": {
    "created": 205,
    "lost": 24
   }
  },
  "fewest": 1,
  "verdict": "created",
  "link": "#d=checkrefund&f=delay.4.300"
 },
 "samekeys": {
  "storms": 200000,
  "stormsBroken": 254,
  "first5000": 12,
  "one": {
   "tried": 165,
   "broken": 0,
   "kinds": {}
  },
  "two": {
   "tried": 8581,
   "broken": 24,
   "kinds": {
    "lost": 24
   }
  },
  "fewest": 2,
  "verdict": "lost",
  "link": "#d=samekeys&f=crash.app.41,crash.phone.1"
 },
 "noteafter": {
  "storms": 200000,
  "stormsBroken": 210,
  "first5000": 10,
  "one": {
   "tried": 180,
   "broken": 0,
   "kinds": {}
  },
  "two": {
   "tried": 11434,
   "broken": 32,
   "kinds": {
    "lost": 32
   }
  },
  "fewest": 2,
  "verdict": "lost",
  "link": "#d=noteafter&f=crash.app.41,crash.phone.1"
 },
 "cancel": {
  "storms": 200000,
  "stormsBroken": 0,
  "first5000": 0,
  "one": {
   "tried": 192,
   "broken": 0,
   "kinds": {}
  },
  "two": {
   "tried": 11320,
   "broken": 0,
   "kinds": {}
  },
  "fewest": null,
  "verdict": null,
  "link": null
 },
 "journal": {
  "storms": 200000,
  "stormsBroken": 0,
  "first5000": 0,
  "one": {
   "tried": 192,
   "broken": 0,
   "kinds": {}
  },
  "two": {
   "tried": 11198,
   "broken": 0,
   "kinds": {}
  },
  "fewest": null,
  "verdict": null,
  "link": null
 },
 "haiku1": {
  "storms": 200000,
  "stormsBroken": 3007,
  "first5000": 74,
  "one": {
   "tried": 183,
   "broken": 0,
   "kinds": {}
  },
  "two": {
   "tried": 11438,
   "broken": 124,
   "kinds": {
    "lost": 124
   }
  },
  "fewest": 2,
  "verdict": "lost",
  "link": "#d=haiku1&f=drop.3,crash.phone.1"
 },
 "haiku2": {
  "storms": 200000,
  "stormsBroken": 0,
  "first5000": 0,
  "one": {
   "tried": 201,
   "broken": 0,
   "kinds": {}
  },
  "two": {
   "tried": 12251,
   "broken": 0,
   "kinds": {}
  },
  "fewest": null,
  "verdict": null,
  "link": null
 },
 "sonnet1": {
  "storms": 200000,
  "stormsBroken": 0,
  "first5000": 0,
  "one": {
   "tried": 186,
   "broken": 0,
   "kinds": {}
  },
  "two": {
   "tried": 10348,
   "broken": 0,
   "kinds": {}
  },
  "fewest": null,
  "verdict": null,
  "link": null
 },
 "sonnet2": {
  "storms": 200000,
  "stormsBroken": 0,
  "first5000": 0,
  "one": {
   "tried": 195,
   "broken": 0,
   "kinds": {}
  },
  "two": {
   "tried": 11325,
   "broken": 0,
   "kinds": {}
  },
  "fewest": null,
  "verdict": null,
  "link": null
 },
 "opus1": {
  "storms": 200000,
  "stormsBroken": 0,
  "first5000": 0,
  "one": {
   "tried": 198,
   "broken": 0,
   "kinds": {}
  },
  "two": {
   "tried": 11796,
   "broken": 0,
   "kinds": {}
  },
  "fewest": null,
  "verdict": null,
  "link": null
 },
 "opus2": {
  "storms": 200000,
  "stormsBroken": 0,
  "first5000": 0,
  "one": {
   "tried": 201,
   "broken": 0,
   "kinds": {}
  },
  "two": {
   "tried": 12150,
   "broken": 0,
   "kinds": {}
  },
  "fewest": null,
  "verdict": null,
  "link": null
 }
};
