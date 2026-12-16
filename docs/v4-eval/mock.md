# Vision evaluation: mock

> Demo stand-in: these numbers only show the harness works. They say nothing about any real model.

120 photos (120 synthetic, 0 real), seed 7. Invalid after one retry: 0.

| Band | Identify photos | Top-1 | Top-3 | Shelf lines | Mean count error (packs) | "Check this" | Confident but wrong (>= 0.8) |
|---|---|---|---|---|---|---|---|
| All | 60 | 76.7% | 76.7% | 183 | 0.21 | 71.6% | 0.4% |
| Easy | 22 | 95.5% | 95.5% | 43 | 0.02 | 27.7% | 1.5% |
| Medium | 17 | 58.8% | 58.8% | 61 | 0.16 | 71.8% | 0% |
| Hard | 21 | 71.4% | 71.4% | 79 | 0.34 | 100% | 0% |
