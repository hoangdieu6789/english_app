// How to say each English sound (the mouth-shape guide, /sounds): short steps, the usual
// Vietnamese-speaker mistake and how to fix it, and example words. One entry per Azure en-US
// phoneme in lib/mouth-shapes.ts ("hh" uses the "h" entry). English and Vietnamese live here
// (like lib/minimal-pairs.ts) so only the pages that show the guide load the text.
// Checks: npm run test:mouth (every sound has an entry, every entry has en + vi text).
import type { Lang } from "@/lib/i18n/languages";
import type { MouthSound, SoundGroup } from "@/lib/mouth-shapes";

/** note: one extra line shown under the steps (what the picture shows, a common variant). */
export type GuideText = { steps: string[]; mistake: string; fix: string; note?: string };
export type GuideEntry = { examples: string[]; text: Record<Lang, GuideText> };

export const GUIDE: Record<string, GuideEntry> = {
  iy: {
    examples: ["see", "sheep", "eat", "team"],
    text: {
      en: {
        steps: ["Spread your lips a little, like a small smile.", "Lift the front of your tongue high, close to the roof of your mouth (not touching).", "Make it long and tense: \"eee\"."],
        mistake: "Saying it short, so sheep sounds like ship (and leave like live).",
        fix: "Smile more and hold the sound longer than /ɪ/. The muscles under your chin get a little tight.",
      },
      vi: {
        steps: ["Kéo môi sang hai bên một chút, như đang mỉm cười.", "Nâng phần trước của lưỡi lên cao, gần vòm miệng (không chạm).", "Kéo dài và căng: \"iii\"."],
        mistake: "Nói quá ngắn, nên sheep nghe thành ship (leave thành live).",
        fix: "Cười rộng hơn và giữ âm lâu hơn /ɪ/. Cơ dưới cằm sẽ hơi căng lên.",
      },
    },
  },
  ih: {
    examples: ["ship", "sit", "big", "fish"],
    text: {
      en: {
        steps: ["Relax your lips; don't smile.", "Tongue high and front, but a bit lower and looser than for /i/.", "Keep it short."],
        mistake: "Saying a long, tight \"i\", so ship sounds like sheep.",
        fix: "Relax your jaw and tongue and cut the sound short. It sits between \"i\" and \"ê\".",
      },
      vi: {
        steps: ["Thả lỏng môi, không cười.", "Lưỡi cao và ở phía trước, nhưng thấp và lỏng hơn khi nói /i/.", "Nói ngắn, gọn."],
        mistake: "Nói thành \"i\" dài và căng của tiếng Việt, nên ship nghe như sheep.",
        fix: "Thả lỏng hàm và lưỡi, cắt âm thật ngắn. Âm này nằm giữa \"i\" và \"ê\".",
      },
    },
  },
  eh: {
    examples: ["bed", "red", "said", "men"],
    text: {
      en: {
        steps: ["Open your jaw a little more than for /ɪ/.", "Tongue front, not high; lips relaxed.", "Keep it short."],
        mistake: "Mixing it up with /æ/ (bed and bad), or adding an \"i\" at the end (\"bayd\").",
        fix: "It is close to the Vietnamese \"e\" in \"xe\", said short. For /æ/, open much wider.",
      },
      vi: {
        steps: ["Mở hàm rộng hơn khi nói /ɪ/ một chút.", "Lưỡi ở phía trước, không cao; môi thả lỏng.", "Nói ngắn."],
        mistake: "Lẫn với /æ/ (bed và bad), hoặc thêm \"i\" ở cuối thành \"bêi\".",
        fix: "Gần giống chữ \"e\" trong \"xe\", nói ngắn. Với /æ/ thì mở miệng rộng hơn nhiều.",
      },
    },
  },
  ae: {
    examples: ["cat", "bad", "man", "apple"],
    text: {
      en: {
        steps: ["Drop your jaw wide open.", "Spread your lips; tongue low and forward, tip behind your lower teeth.", "The sound sits between \"a\" and \"e\"."],
        mistake: "Saying /ɛ/, so bad sounds like bed, or a plain Vietnamese \"a\".",
        fix: "Start from \"e\" and open your jaw much more, tongue still forward. In a mirror you should see your lower teeth.",
      },
      vi: {
        steps: ["Hạ hàm xuống, mở miệng rộng.", "Kéo môi sang hai bên; lưỡi thấp và ở phía trước, đầu lưỡi sau răng dưới.", "Âm nằm giữa \"a\" và \"e\"."],
        mistake: "Nói thành /ɛ/ (\"e\"), nên bad nghe như bed, hoặc thành \"a\" của tiếng Việt.",
        fix: "Bắt đầu từ \"e\" rồi mở hàm rộng hơn nhiều, lưỡi vẫn ở phía trước. Soi gương: bạn phải thấy răng dưới.",
      },
    },
  },
  aa: {
    examples: ["hot", "father", "stop", "car"],
    text: {
      en: {
        steps: ["Open your mouth wide and drop your jaw.", "Tongue low and pulled back; lips relaxed, not rounded.", "Like the \"ahh\" at the doctor's."],
        mistake: "Rounding the lips into \"o\" (hot like Vietnamese \"hót\"), or making it too short.",
        fix: "Keep your lips open, not round: like the \"a\" in \"ba\", but deeper in your throat.",
      },
      vi: {
        steps: ["Mở miệng rộng, hạ hàm xuống.", "Lưỡi thấp và lùi về sau; môi thả lỏng, không tròn.", "Giống tiếng \"aa\" khi bác sĩ khám họng."],
        mistake: "Tròn môi thành \"o\" (hot đọc thành \"hót\"), hoặc nói quá ngắn.",
        fix: "Giữ môi mở, không tròn, giống \"a\" trong \"ba\" nhưng sâu hơn trong họng.",
      },
    },
  },
  ao: {
    examples: ["law", "thought", "call", "saw"],
    text: {
      en: {
        steps: ["Open your jaw fairly wide.", "Round your lips a little (an oval, not a small circle).", "Tongue low and back. Many Americans say it like /ɑ/."],
        mistake: "Saying a short, tight \"ô\", or sliding into \"ou\".",
        fix: "Keep the jaw low and the lips only lightly round. It is near the Vietnamese \"o\" in \"to\", held a bit longer.",
      },
      vi: {
        steps: ["Mở hàm khá rộng.", "Tròn môi nhẹ (hình bầu dục, không phải vòng tròn nhỏ).", "Lưỡi thấp và lùi về sau. Nhiều người Mỹ nói gần như /ɑ/."],
        mistake: "Nói thành \"ô\" ngắn và căng, hoặc trượt thành \"âu\".",
        fix: "Giữ hàm thấp, môi tròn nhẹ; gần với \"o\" trong \"to\", kéo dài hơn một chút.",
      },
    },
  },
  ah: {
    examples: ["cup", "but", "love", "much"],
    text: {
      en: {
        steps: ["Open your mouth halfway, relaxed.", "Tongue rests in the middle; lips neutral.", "Short, like a surprised \"uh!\"."],
        mistake: "Saying a Vietnamese \"a\" (cup like \"cáp\"), or a long \"ơ\".",
        fix: "It is close to the Vietnamese \"â\" in \"cân\": short and relaxed.",
      },
      vi: {
        steps: ["Mở miệng vừa phải, thả lỏng.", "Lưỡi nằm ở giữa; môi bình thường.", "Ngắn, như tiếng \"ấ!\" khi ngạc nhiên."],
        mistake: "Nói thành \"a\" (cup nghe như \"cáp\") hoặc \"ơ\" kéo dài.",
        fix: "Gần với \"â\" trong \"cân\": ngắn và thả lỏng.",
      },
    },
  },
  ax: {
    examples: ["about", "banana", "sofa", "today"],
    text: {
      en: {
        steps: ["Relax everything: lips, jaw and tongue.", "Mouth a little open, tongue in the middle.", "Very short and weak; it is never stressed."],
        mistake: "Reading the letter (\"a-bout\" with a full \"a\"), or giving every syllable the same force.",
        fix: "Say the stressed syllable strong and the schwa tiny, like a quick \"ơ\": a·BOUT, ba·NA·na.",
      },
      vi: {
        steps: ["Thả lỏng hết: môi, hàm và lưỡi.", "Miệng hơi mở, lưỡi nằm giữa.", "Rất ngắn và nhẹ; không bao giờ là âm nhấn."],
        mistake: "Đọc theo chữ viết (\"a-bao\" với \"a\" rõ), hoặc nói mọi âm tiết mạnh như nhau.",
        fix: "Nhấn mạnh âm tiết chính và nói schwa thật nhẹ, như \"ơ\" lướt nhanh: a·BOUT, ba·NA·na.",
      },
    },
  },
  er: {
    examples: ["bird", "her", "work", "first"],
    text: {
      en: {
        steps: ["Lift your tongue tip and pull it back a little; it does not touch the roof.", "Round your lips slightly.", "Hold one steady sound: \"er\"."],
        mistake: "Saying a plain \"ơ\" with no R (bird like \"bớt\"), or dropping the R.",
        fix: "Say \"ơ\" and slowly curl your tongue tip up and back: the sound gets darker. Keep the tip off the roof.",
        note: "The picture shows the curled R. A bunched R works too: tip down, the middle of the tongue pushed up and back.",
      },
      vi: {
        steps: ["Nâng đầu lưỡi lên và hơi cong về sau; không chạm vòm miệng.", "Tròn môi nhẹ.", "Giữ một âm đều: \"ơr\"."],
        mistake: "Nói thành \"ơ\" không có âm R (bird nghe như \"bớt\"), hoặc bỏ R.",
        fix: "Nói \"ơ\" rồi từ từ cong đầu lưỡi lên và lùi về sau: âm sẽ \"đục\" hơn. Đầu lưỡi không chạm vòm.",
        note: "Hình vẽ là R cong lưỡi. R \"dồn lưỡi\" cũng được: đầu lưỡi để thấp, phần giữa lưỡi đẩy lên và lùi về sau.",
      },
    },
  },
  uh: {
    examples: ["book", "good", "put", "could"],
    text: {
      en: {
        steps: ["Round your lips loosely; don't push them out.", "Tongue high and back, but relaxed.", "Keep it short."],
        mistake: "Saying a long, tight \"u\", so full sounds like fool and pull like pool.",
        fix: "Relax your lips and jaw and cut it short: a quick, loose \"u\".",
      },
      vi: {
        steps: ["Tròn môi lỏng, không chu ra.", "Lưỡi cao và lùi về sau nhưng thả lỏng.", "Nói ngắn."],
        mistake: "Nói thành \"u\" dài và căng, nên full nghe như fool, pull như pool.",
        fix: "Thả lỏng môi và hàm, cắt âm thật ngắn: một chữ \"u\" nhanh và lỏng.",
      },
    },
  },
  uw: {
    examples: ["food", "blue", "too", "school"],
    text: {
      en: {
        steps: ["Round your lips into a small circle and push them forward.", "Lift the back of your tongue high.", "Long and tense: \"ooo\"."],
        mistake: "Not rounding enough, or saying it short, so pool sounds like pull.",
        fix: "Push your lips out like a kiss and hold the sound: a Vietnamese \"u\", made longer.",
      },
      vi: {
        steps: ["Tròn môi thành vòng nhỏ và chu ra trước.", "Nâng cao phần sau của lưỡi.", "Dài và căng: \"uuu\"."],
        mistake: "Tròn môi chưa đủ hoặc nói ngắn, nên pool nghe như pull.",
        fix: "Chu môi như khi hôn và giữ âm: giống \"u\" tiếng Việt nhưng kéo dài hơn.",
      },
    },
  },
  ey: {
    examples: ["day", "say", "name", "late"],
    text: {
      en: {
        steps: ["Start at \"ê\", lips a little spread.", "Glide your tongue up to /ɪ/.", "Two parts in one smooth move: \"ê-i\"."],
        mistake: "Saying a flat \"ê\" with no glide (late like \"lết\").",
        fix: "Say \"ê\", then slide to \"i\": \"ê-i\". Your jaw closes a little at the end.",
      },
      vi: {
        steps: ["Bắt đầu ở \"ê\", môi hơi kéo sang hai bên.", "Trượt lưỡi lên về /ɪ/.", "Hai phần trong một lần trượt liền: \"ê-i\"."],
        mistake: "Nói thành \"ê\" phẳng, không trượt (late nghe như \"lết\").",
        fix: "Nói \"ê\" rồi trượt sang \"i\": \"ê-i\". Hàm khép lại một chút ở cuối.",
      },
    },
  },
  ay: {
    examples: ["my", "time", "nice", "buy"],
    text: {
      en: {
        steps: ["Start with your mouth open, tongue low: \"a\".", "Glide up to /ɪ/; your jaw closes.", "The first part is longer than the end."],
        mistake: "Losing the glide (time like \"tam\"), or dropping the last consonant (nice → \"nai\").",
        fix: "It is like the Vietnamese \"ai\" in \"hai\". Then say the last consonant clearly: nai-s.",
      },
      vi: {
        steps: ["Bắt đầu miệng mở, lưỡi thấp: \"a\".", "Trượt lên /ɪ/; hàm khép lại.", "Phần đầu dài hơn phần cuối."],
        mistake: "Bỏ phần trượt (time thành \"tam\") hoặc bỏ phụ âm cuối (nice thành \"nai\").",
        fix: "Giống \"ai\" trong \"hai\". Rồi nói rõ phụ âm cuối: nai-s.",
      },
    },
  },
  oy: {
    examples: ["boy", "toy", "voice", "coin"],
    text: {
      en: {
        steps: ["Start with lips lightly rounded and an open jaw: /ɔ/.", "Glide to /ɪ/ while your lips relax.", "One smooth move."],
        mistake: "Splitting it into two syllables, or dropping the last consonant (voice → \"voi\").",
        fix: "It is close to the Vietnamese \"oi\" in \"đói\". Keep it one syllable and finish the consonant.",
      },
      vi: {
        steps: ["Bắt đầu môi hơi tròn, hàm mở: /ɔ/.", "Trượt sang /ɪ/, môi dần thả lỏng.", "Một lần trượt liền."],
        mistake: "Tách thành hai âm tiết, hoặc bỏ phụ âm cuối (voice thành \"voi\").",
        fix: "Gần với \"oi\" trong \"đói\". Giữ trong một âm tiết và nói hết phụ âm cuối.",
      },
    },
  },
  aw: {
    examples: ["now", "house", "out", "down"],
    text: {
      en: {
        steps: ["Start open, tongue low: \"a\".", "Glide to /ʊ/ while your lips round a little.", "Your jaw closes a little at the end."],
        mistake: "No lip rounding at the end, or dropping the last consonant (house → \"hao\").",
        fix: "It is like the Vietnamese \"ao\" in \"sao\", ending with round lips. Then add the last sound: hao-s.",
      },
      vi: {
        steps: ["Bắt đầu mở miệng, lưỡi thấp: \"a\".", "Trượt sang /ʊ/, môi hơi tròn lại.", "Cuối âm hàm khép lại một chút."],
        mistake: "Không tròn môi ở cuối, hoặc bỏ phụ âm cuối (house thành \"hao\").",
        fix: "Giống \"ao\" trong \"sao\", kết thúc với môi tròn. Rồi thêm âm cuối: hao-s.",
      },
    },
  },
  ow: {
    examples: ["go", "home", "know", "phone"],
    text: {
      en: {
        steps: ["Start with lips lightly rounded: \"ô\".", "Glide toward /ʊ/: your lips get rounder and push forward.", "Don't hold one flat sound."],
        mistake: "Saying a flat \"ô\" (go like \"gô\", home like \"hôm\").",
        fix: "Let your lips close in while you say it: \"ô-u\".",
      },
      vi: {
        steps: ["Bắt đầu môi hơi tròn: \"ô\".", "Trượt về /ʊ/: môi tròn hơn, nhỏ lại và hơi chu ra.", "Đừng giữ phẳng một âm."],
        mistake: "Nói thành \"ô\" phẳng (go thành \"gô\", home thành \"hôm\").",
        fix: "Môi khép tròn dần trong khi nói: \"ô-u\".",
      },
    },
  },
  p: {
    examples: ["pen", "pay", "paper", "apart"],
    text: {
      en: {
        steps: ["Press your lips together.", "Build up air behind them, then open with a puff.", "No voice. At the start of a stressed syllable the puff is strong: hold your hand in front and feel it."],
        mistake: "No puff, so pea sounds like bee; or dropping it at the end (stop → \"sto\").",
        fix: "Hand in front of your mouth: you feel air on /p/, not on /b/. At the end of a word, close your lips firmly.",
        note: "No puff after s (spin, stop) or in a weak syllable (happy).",
      },
      vi: {
        steps: ["Mím hai môi lại.", "Dồn hơi sau môi rồi bật ra với một luồng hơi.", "Không rung cổ. Ở đầu âm tiết được nhấn luồng hơi mạnh: để tay trước miệng sẽ thấy."],
        mistake: "Không bật hơi nên pea nghe như bee; hoặc bỏ âm ở cuối từ (stop thành \"sto\").",
        fix: "Để tay trước miệng: nói /p/ phải thấy hơi, /b/ thì không. Ở cuối từ, nhớ mím chặt môi.",
        note: "Sau s (spin, stop) và ở âm tiết nhẹ (happy) thì không bật hơi.",
      },
    },
  },
  b: {
    examples: ["bed", "baby", "job", "about"],
    text: {
      en: {
        steps: ["Press your lips together.", "Turn your voice on and open gently, without a strong puff.", "At the end of a word, still close your lips (job)."],
        mistake: "Dropping it at the end (job → \"jo\"), or saying /p/.",
        fix: "Touch your throat: it should buzz. Close your lips at the end of job and cab.",
      },
      vi: {
        steps: ["Mím hai môi lại.", "Rung cổ họng và mở môi nhẹ, không bật hơi mạnh.", "Ở cuối từ vẫn mím môi lại (job)."],
        mistake: "Bỏ âm ở cuối từ (job thành \"jo\") hoặc nói thành /p/.",
        fix: "Đặt tay lên cổ họng: phải thấy rung. Nhớ mím môi ở cuối job, cab.",
      },
    },
  },
  t: {
    examples: ["tea", "time", "top", "ten"],
    text: {
      en: {
        steps: ["Press your tongue tip on the ridge just behind your upper teeth.", "Hold the air, then let it go with a puff.", "No voice. At the end of a word, still touch the ridge (cat)."],
        mistake: "A Vietnamese \"t\" with no puff, or dropping the final /t/ (cat → \"ca\").",
        fix: "At the start of a word it is closer to the Vietnamese \"th\" in \"thế\" than to \"t\". At the end, stop the air with your tongue on the ridge; don't drop it.",
        note: "No puff after s (stop) or in a weak syllable. Between vowels (water, city) American English often says t like a quick d.",
      },
      vi: {
        steps: ["Đặt đầu lưỡi lên phần lợi ngay sau răng cửa trên.", "Giữ hơi rồi bật ra với một luồng hơi.", "Không rung cổ. Ở cuối từ vẫn chạm lưỡi lên lợi (cat)."],
        mistake: "Nói như \"t\" tiếng Việt không bật hơi, hoặc bỏ /t/ cuối (cat thành \"ca\").",
        fix: "Ở đầu từ, /t/ gần với \"th\" trong \"thế\" hơn là \"t\". Ở cuối từ, chặn hơi bằng đầu lưỡi trên lợi, đừng bỏ.",
        note: "Sau s (stop) và ở âm tiết nhẹ thì không bật hơi. Giữa hai nguyên âm (water, city) người Mỹ thường nói t như một tiếng d rất nhanh.",
      },
    },
  },
  d: {
    examples: ["dog", "day", "need", "dad"],
    text: {
      en: {
        steps: ["Tongue tip on the ridge behind your upper teeth.", "Voice on; let go gently.", "Keep it at the end of words (need, played)."],
        mistake: "A heavy Vietnamese \"đ\", or dropping the final /d/ (need → \"nee\", played → \"play\").",
        fix: "Touch the ridge lightly with the tip, voice on. At the end, hold your tongue there for a moment.",
      },
      vi: {
        steps: ["Đầu lưỡi chạm lợi sau răng cửa trên.", "Rung cổ, bật ra nhẹ.", "Giữ âm ở cuối từ (need, played)."],
        mistake: "Nói thành \"đ\" nặng của tiếng Việt, hoặc bỏ /d/ cuối (need thành \"nee\", played thành \"play\").",
        fix: "Chạm nhẹ đầu lưỡi lên lợi, có rung cổ. Ở cuối từ, giữ lưỡi ở đó một chút.",
      },
    },
  },
  k: {
    examples: ["key", "cat", "cool", "because"],
    text: {
      en: {
        steps: ["Lift the back of your tongue against the soft palate.", "Hold the air, then let it go with a puff.", "No voice; your tongue tip stays down. The puff is strong at the start of a stressed syllable."],
        mistake: "Swallowing the final /k/ (book → \"bu\"), or no puff at the start.",
        fix: "Feel the puff on key and cat. At the end, close the back of your tongue fully so the /k/ is heard: boo-k.",
        note: "No puff after s (sky, school) or in a weak syllable (taken).",
      },
      vi: {
        steps: ["Nâng phần sau của lưỡi chạm vòm miệng mềm.", "Giữ hơi rồi bật ra với một luồng hơi.", "Không rung cổ; đầu lưỡi để thấp. Ở đầu âm tiết được nhấn luồng hơi mạnh."],
        mistake: "Nuốt mất /k/ cuối (book thành \"bu\"), hoặc không bật hơi ở đầu từ.",
        fix: "Cảm nhận luồng hơi khi nói key, cat. Ở cuối từ, đóng hẳn phần sau lưỡi để nghe được /k/: boo-k.",
        note: "Sau s (sky, school) và ở âm tiết nhẹ (taken) thì không bật hơi.",
      },
    },
  },
  g: {
    examples: ["go", "good", "big", "again"],
    text: {
      en: {
        steps: ["Back of the tongue against the soft palate.", "Voice on; let go gently, no strong puff.", "Keep it at the end of words (big, dog)."],
        mistake: "A soft Vietnamese \"g\" (as in \"ga\"), where the air keeps leaking through, instead of a full stop; or saying /k/, or dropping the final /g/ (big → \"bi\").",
        fix: "Block the air completely with the back of your tongue, then let go: /g/ is /k/ with voice. Touch your throat: it buzzes. At the end, close the back of your tongue: bi-g.",
      },
      vi: {
        steps: ["Phần sau của lưỡi chạm vòm miệng mềm.", "Rung cổ, bật ra nhẹ, không có hơi mạnh.", "Giữ âm ở cuối từ (big, dog)."],
        mistake: "Nói như \"g\" tiếng Việt (trong \"ga\"), quá mềm vì hơi vẫn lọt qua, thay vì chặn hẳn; hoặc nói thành /k/, hoặc bỏ /g/ cuối (big thành \"bi\").",
        fix: "Chặn hẳn hơi bằng phần sau lưỡi rồi mới bật ra: /g/ là /k/ có rung cổ. Đặt tay lên cổ: phải rung. Ở cuối từ, đóng phần sau lưỡi: bi-g.",
      },
    },
  },
  f: {
    examples: ["fan", "five", "coffee", "life"],
    text: {
      en: {
        steps: ["Touch your upper teeth lightly to your lower lip.", "Blow air out through the small gap.", "No voice."],
        mistake: "Dropping /f/ at the end of a word (life → \"lai\").",
        fix: "Keep your teeth on your lip and blow a little longer at the end: lai-fff.",
      },
      vi: {
        steps: ["Đặt nhẹ răng cửa trên lên môi dưới.", "Thổi hơi ra qua khe hở nhỏ.", "Không rung cổ."],
        mistake: "Bỏ /f/ ở cuối từ (life thành \"lai\").",
        fix: "Giữ răng trên môi và thổi hơi thêm một chút ở cuối: lai-fff.",
      },
    },
  },
  v: {
    examples: ["very", "voice", "have", "love"],
    text: {
      en: {
        steps: ["Upper teeth on your lower lip, like /f/.", "Turn your voice on: it buzzes.", "Keep the buzz at the end of words (have, love)."],
        mistake: "At the start a Vietnamese \"v\" is fine; the problem is the end: have → \"ha\" or \"haf\". Some learners also say /b/ (very → \"berry\").",
        fix: "Your teeth touch your lip; your two lips don't touch. Your lower lip should tickle.",
      },
      vi: {
        steps: ["Răng trên đặt lên môi dưới, như /f/.", "Rung cổ họng: có tiếng \"vvv\".", "Giữ tiếng rung ở cuối từ (have, love)."],
        mistake: "Ở đầu từ \"v\" tiếng Việt là được; lỗi hay gặp ở cuối từ: have thành \"ha\" hoặc \"haf\". Một số bạn còn nói thành /b/ (very thành \"berry\").",
        fix: "Răng chạm môi, hai môi không chạm nhau. Môi dưới sẽ thấy hơi nhột.",
      },
    },
  },
  th: {
    examples: ["think", "three", "thank", "bath"],
    text: {
      en: {
        steps: ["Put your tongue tip lightly between your upper and lower teeth.", "Blow air out over your tongue.", "No voice; the air keeps flowing (don't stop it)."],
        mistake: "Reading it like the Vietnamese \"th\" (a /t/ with air: three → \"tree\"), or saying /s/ (think → \"sink\") or /f/.",
        fix: "Use a mirror: you should see the tip of your tongue. Hold it there and blow: \"thhh\".",
      },
      vi: {
        steps: ["Đặt nhẹ đầu lưỡi giữa răng trên và răng dưới.", "Thổi hơi ra qua mặt lưỡi.", "Không rung cổ; hơi đi ra liên tục (không chặn lại)."],
        mistake: "Đọc như \"th\" tiếng Việt (thành /t/: three thành \"tree\"), hoặc thành /s/ (think thành \"sink\") hay /f/.",
        fix: "Soi gương: phải thấy đầu lưỡi. Giữ lưỡi ở đó và thổi: \"thhh\".",
      },
    },
  },
  dh: {
    examples: ["this", "that", "mother", "breathe"],
    text: {
      en: {
        steps: ["Tongue tip between your teeth, like /θ/.", "Voice on: your tongue buzzes.", "Keep it soft; in the, this and that it is short."],
        mistake: "Saying /d/ (they → \"đây\") or /z/ (this → \"zis\").",
        fix: "Start with a long buzzing /ð/ with your tongue out, then make it shorter: ðððis → this.",
      },
      vi: {
        steps: ["Đầu lưỡi giữa hai hàm răng, như /θ/.", "Rung cổ: đầu lưỡi rung nhẹ.", "Nói nhẹ; trong the, this, that âm này ngắn."],
        mistake: "Nói thành /d/ (they thành \"đây\") hoặc /z/ (this thành \"zis\").",
        fix: "Bắt đầu bằng /ð/ dài có rung với lưỡi thò ra, rồi rút ngắn dần: ðððis → this.",
      },
    },
  },
  s: {
    examples: ["see", "sun", "bus", "cats"],
    text: {
      en: {
        steps: ["Tongue tip close to the ridge behind your upper teeth, not touching.", "Teeth almost together; lips a little spread.", "Push out a thin stream of air: a clear hiss, no voice."],
        mistake: "Dropping the final /s/ (cats → \"cat\", likes → \"like\"), or making it sound like \"sh\" (sea → she).",
        fix: "Smile a little and keep your tongue forward. Finish every plural: cat-s, book-s, and hiss for a moment.",
      },
      vi: {
        steps: ["Đầu lưỡi gần lợi sau răng cửa trên, không chạm.", "Hai hàm răng gần khít; môi hơi kéo sang bên.", "Đẩy một luồng hơi mỏng: tiếng \"xì\" rõ, không rung cổ."],
        mistake: "Bỏ /s/ cuối (cats thành \"cat\", likes thành \"like\"), hoặc nói gần với \"sh\" (sea nghe như she).",
        fix: "Hơi cười và giữ lưỡi ở phía trước. Nói hết đuôi số nhiều: cat-s, book-s, giữ tiếng xì một chút.",
      },
    },
  },
  z: {
    examples: ["zoo", "is", "dogs", "easy"],
    text: {
      en: {
        steps: ["Tongue as for /s/: close to the ridge.", "Turn your voice on: a bee's \"zzz\".", "Many endings are /z/: dogs, plays, is, was."],
        mistake: "Dropping it at the end (dogs → \"dog\"), or turning the end into /s/.",
        fix: "Touch your throat on dogs: the last sound should buzz. Don't stop your voice before the word ends.",
      },
      vi: {
        steps: ["Lưỡi như khi nói /s/: gần lợi trên.", "Rung cổ: tiếng \"zzz\" như ong bay.", "Nhiều đuôi từ là /z/: dogs, plays, is, was."],
        mistake: "Bỏ ở cuối từ (dogs thành \"dog\"), hoặc biến âm cuối thành /s/.",
        fix: "Đặt tay lên cổ khi nói dogs: âm cuối phải rung. Đừng tắt tiếng trước khi hết từ.",
      },
    },
  },
  sh: {
    examples: ["she", "shop", "fish", "nation"],
    text: {
      en: {
        steps: ["Move your tongue a little back from the /s/ place and raise its middle.", "Round your lips and push them forward.", "Blow a soft \"shh\", no voice."],
        mistake: "Saying /s/ (she → \"see\", ship → \"sip\"). It is common because the Northern accent says Vietnamese \"s\" and \"x\" the same.",
        fix: "Make the \"be quiet\" sound, \"shh\", with your lips pushed out. For /s/ smile; for /ʃ/ push your lips out.",
      },
      vi: {
        steps: ["Lùi lưỡi về sau một chút so với /s/ và nâng phần giữa lưỡi lên.", "Tròn môi và chu ra trước.", "Thổi nhẹ \"suỵt\", không rung cổ."],
        mistake: "Nói thành /s/ (she thành \"see\", ship thành \"sip\"), hay gặp vì giọng Bắc đọc \"s\" và \"x\" giống nhau.",
        fix: "Làm tiếng \"suỵt\" bảo im lặng, môi chu ra. /s/ thì cười, /ʃ/ thì chu môi.",
      },
    },
  },
  zh: {
    examples: ["vision", "usually", "measure", "television"],
    text: {
      en: {
        steps: ["Tongue and lips as for /ʃ/.", "Turn your voice on.", "A rare sound, found in -sion and -sure words."],
        mistake: "Saying /z/ or /dʒ/ (usually → \"u-zu-ly\").",
        fix: "Say a long \"shhh\", then add your voice without moving anything: it turns into /ʒ/.",
      },
      vi: {
        steps: ["Lưỡi và môi như khi nói /ʃ/.", "Rung cổ họng.", "Âm ít gặp, có trong các từ -sion, -sure."],
        mistake: "Nói thành /z/ hoặc /dʒ/ (usually thành \"diu-du-ly\").",
        fix: "Nói \"shhh\" dài, rồi thêm rung cổ mà không đổi khẩu hình: âm sẽ thành /ʒ/.",
      },
    },
  },
  h: {
    examples: ["hat", "house", "who", "behind"],
    text: {
      en: {
        steps: ["Open your mouth for the next vowel.", "Breathe out a soft puff from your throat, like fogging a mirror.", "No voice and no noise in the mouth."],
        mistake: "Making it harsh like the Vietnamese \"kh\", or dropping it.",
        fix: "Breathe on your hand: you feel warm air. A light \"h\", not a scratchy \"kh\".",
      },
      vi: {
        steps: ["Mở miệng sẵn cho nguyên âm tiếp theo.", "Thở ra nhẹ từ cổ họng, như hà hơi lên gương.", "Không rung cổ, không cọ xát trong miệng."],
        mistake: "Nói quá mạnh như \"kh\", hoặc bỏ mất âm.",
        fix: "Hà hơi vào tay: thấy hơi ấm. \"h\" nhẹ, không phải \"kh\" khàn.",
      },
    },
  },
  ch: {
    examples: ["chair", "much", "teacher", "watch"],
    text: {
      en: {
        steps: ["Start like /t/ but a bit further back: tongue tip just behind the ridge, lips pushed out.", "Let go into /ʃ/ (\"sh\").", "No voice. One quick sound: t + sh."],
        mistake: "A flat Vietnamese \"ch\" with no lip rounding, /ʃ/ with no stop, or dropping it at the end (much → \"mơ\").",
        fix: "Push your lips out and start with a stop: t-sh. At the end, keep it: mu-ch.",
      },
      vi: {
        steps: ["Bắt đầu như /t/ nhưng lùi về sau một chút: đầu lưỡi chạm ngay sau lợi, môi chu ra.", "Bật ra thành /ʃ/ (\"sh\").", "Không rung cổ. Một âm nhanh: t + sh."],
        mistake: "Đọc như \"ch\" tiếng Việt (bẹt, không chu môi), thành /ʃ/ mà không chặn, hoặc bỏ ở cuối từ (much thành \"mơ\").",
        fix: "Chu môi và bắt đầu bằng một tiếng chặn: t-sh. Ở cuối từ vẫn giữ: mu-ch.",
      },
    },
  },
  jh: {
    examples: ["job", "just", "age", "bridge"],
    text: {
      en: {
        steps: ["Start like /d/ but a bit further back: tongue tip just behind the ridge, lips pushed out.", "Let go into /ʒ/, with voice.", "One quick sound: d + zh."],
        mistake: "Saying the Vietnamese \"gi\" or /z/ (job → \"zop\"), or dropping it at the end (age → \"ây\").",
        fix: "Push your lips out, start with a stop and keep your voice on: d-zh. At the end: ay-dʒ.",
      },
      vi: {
        steps: ["Bắt đầu như /d/ nhưng lùi về sau một chút: đầu lưỡi chạm ngay sau lợi, môi chu ra.", "Bật ra thành /ʒ/, có rung cổ.", "Một âm nhanh: d + zh."],
        mistake: "Đọc như \"gi\" tiếng Việt hoặc /z/ (job thành \"zop\"), hoặc bỏ ở cuối từ (age thành \"ây\").",
        fix: "Chu môi, bắt đầu bằng tiếng chặn và có rung cổ: d-zh. Ở cuối từ: ây-dʒ.",
      },
    },
  },
  m: {
    examples: ["man", "mother", "time", "summer"],
    text: {
      en: {
        steps: ["Close your lips.", "Hum: the air goes out through your nose.", "At the end of a word keep your lips closed (time, home)."],
        mistake: "Usually easy for Vietnamese speakers; just don't drop it after a long vowel (time → \"tai\").",
        fix: "Close your lips and hum \"mmm\" a little longer at the end.",
      },
      vi: {
        steps: ["Mím môi lại.", "Ngân \"mmm\": hơi đi ra bằng mũi.", "Ở cuối từ giữ môi khép (time, home)."],
        mistake: "Thường dễ với người Việt; chỉ cần đừng bỏ sau nguyên âm dài (time thành \"tai\").",
        fix: "Mím môi và ngân \"mmm\" lâu hơn một chút ở cuối.",
      },
    },
  },
  n: {
    examples: ["no", "name", "sun", "ten"],
    text: {
      en: {
        steps: ["Tongue tip on the ridge behind your upper teeth.", "Hum through your nose.", "At the end of a word the tip must touch the ridge (sun, ten)."],
        mistake: "Mixing /n/ and /l/ (night and light), common in some Northern accents; or ending with \"ng\" (ten → \"teng\").",
        fix: "For /n/ the air goes through your nose: pinch your nose and the sound stops. For /l/ it keeps going.",
      },
      vi: {
        steps: ["Đầu lưỡi chạm lợi sau răng cửa trên.", "Ngân qua mũi.", "Ở cuối từ đầu lưỡi phải chạm lợi (sun, ten)."],
        mistake: "Lẫn /n/ với /l/ (night và light), hay gặp ở một số vùng miền Bắc; hoặc kết thúc thành \"ng\" (ten thành \"teng\").",
        fix: "Với /n/ hơi đi qua mũi: bịt mũi lại thì âm tắt. Với /l/ thì âm vẫn tiếp tục.",
      },
    },
  },
  ng: {
    examples: ["sing", "long", "thinking", "English"],
    text: {
      en: {
        steps: ["Lift the back of your tongue to the soft palate, like /k/.", "Hum through your nose.", "Don't add a /g/ or /k/ after it (sing, not \"sing-g\")."],
        mistake: "Adding a hard /g/ (singing → \"sing-ging\"), or saying /n/ (thinking → \"thinkin\").",
        fix: "It is the Vietnamese \"ng\" in \"sang\". Just stop there; your tongue tip stays down.",
      },
      vi: {
        steps: ["Nâng phần sau của lưỡi chạm vòm miệng mềm, như /k/.", "Ngân qua mũi.", "Đừng thêm /g/ hay /k/ phía sau (sing, không phải \"sing-g\")."],
        mistake: "Thêm /g/ (singing thành \"sing-ging\") hoặc nói thành /n/ (thinking thành \"thinkin\").",
        fix: "Đây chính là \"ng\" trong \"sang\". Dừng ở đó; đầu lưỡi để thấp.",
      },
    },
  },
  l: {
    examples: ["light", "love", "hello", "feel"],
    text: {
      en: {
        steps: ["Tongue tip on the ridge behind your upper teeth.", "Let the air and your voice flow out around the sides of your tongue.", "At the end of a word (feel, school) keep the tip up and raise the back of your tongue: a \"dark\" L."],
        mistake: "Saying /n/ (light → \"night\"), or dropping the final /l/ or turning it into \"u\" (feel → \"fiu\", school → \"sku\").",
        fix: "Hold \"lll\" and pinch your nose: the sound keeps going (for /n/ it stops). At the end, finish with your tongue tip on the ridge.",
        note: "The picture shows the light L at the start of a word (light). For the dark L, also lift the back of your tongue.",
      },
      vi: {
        steps: ["Đầu lưỡi chạm lợi sau răng cửa trên.", "Cho hơi và tiếng đi ra hai bên lưỡi.", "Ở cuối từ (feel, school) vẫn giữ đầu lưỡi lên và nâng phần sau lưỡi: âm L \"tối\"."],
        mistake: "Nói thành /n/ (light thành \"night\"), hoặc bỏ /l/ cuối, biến thành \"u\" (feel thành \"fiu\", school thành \"sku\").",
        fix: "Ngân \"lll\" rồi bịt mũi: âm vẫn tiếp tục (với /n/ thì tắt). Ở cuối từ, kết thúc bằng đầu lưỡi chạm lợi.",
        note: "Hình vẽ là âm L \"sáng\" ở đầu từ (light). Với L \"tối\" ở cuối từ, nâng thêm phần sau lưỡi.",
      },
    },
  },
  r: {
    examples: ["red", "right", "very", "sorry"],
    text: {
      en: {
        steps: ["Curl your tongue tip up and a little back; don't let it touch the roof.", "Round your lips slightly.", "Voice on; no tap and no trill."],
        mistake: "Northern speakers often say /z/, like the Vietnamese \"r\" (red → \"zed\", right → \"zai\"); others tap or roll it.",
        fix: "Start with a long \"er\" (as in her), then open into the vowel: er-ed → red. Your tongue tip never touches anything.",
        note: "The picture shows the curled R. Many Americans use a bunched R instead: tip down, the middle of the tongue pushed up and back. Both sound the same; use the one that is easier.",
      },
      vi: {
        steps: ["Cong đầu lưỡi lên và hơi lùi về sau; không để chạm vòm miệng.", "Tròn môi nhẹ.", "Rung cổ; không bật, không rung lưỡi."],
        mistake: "Giọng Bắc hay đọc thành /z/ như \"r\" tiếng Việt (red thành \"zed\", right thành \"zai\"); giọng khác lại bật hoặc rung lưỡi.",
        fix: "Bắt đầu bằng \"ơr\" dài (như her), rồi mở sang nguyên âm: ơr-ed → red. Đầu lưỡi không chạm vào đâu.",
        note: "Hình vẽ là R cong lưỡi. Nhiều người Mỹ dùng R \"dồn lưỡi\": đầu lưỡi để thấp, phần giữa lưỡi đẩy lên và lùi về sau. Hai cách nghe như nhau; chọn cách nào dễ hơn.",
      },
    },
  },
  w: {
    examples: ["we", "water", "one", "away"],
    text: {
      en: {
        steps: ["Round your lips tightly, as for /u/; the back of your tongue is high.", "Quickly open into the next vowel.", "Voice on; your teeth never touch your lip."],
        mistake: "Saying /v/ (we → \"vi\", wine → vine), or dropping it (would → \"ud\").",
        fix: "Start from a quick \"u\": u-i → we, u-ai → why, like the \"o\" in Vietnamese \"hoa\". No teeth on the lip.",
      },
      vi: {
        steps: ["Tròn chặt môi như khi nói /u/; phần sau lưỡi nâng cao.", "Mở nhanh sang nguyên âm tiếp theo.", "Rung cổ; răng không chạm môi."],
        mistake: "Nói thành /v/ (we thành \"vi\", wine thành vine) hoặc bỏ mất (would thành \"ud\").",
        fix: "Bắt đầu từ \"u\" lướt nhanh: u-i → we, u-ai → why, giống \"o\" trong \"hoa\". Không để răng chạm môi.",
      },
    },
  },
  y: {
    examples: ["yes", "you", "year", "music"],
    text: {
      en: {
        steps: ["Lift the front of your tongue high, as for /i/; lips a little spread.", "Glide quickly into the next vowel.", "Voice on; very short."],
        mistake: "Saying the Vietnamese \"d/gi\" (a /z/: yes → \"zét\"), or dropping it (year → ear).",
        fix: "Start from a quick \"i\": i-es → yes, i-ear → year, like the \"y\" in Vietnamese \"yêu\".",
      },
      vi: {
        steps: ["Nâng phần trước lưỡi lên cao như /i/; môi hơi kéo sang bên.", "Lướt nhanh sang nguyên âm tiếp theo.", "Rung cổ; rất ngắn."],
        mistake: "Đọc như \"d/gi\" (thành /z/: yes thành \"zét\"), hoặc bỏ mất (year thành ear).",
        fix: "Bắt đầu từ \"i\" lướt nhanh: i-es → yes, i-ear → year, giống \"y\" trong \"yêu\".",
      },
    },
  },
};

/** The guide entry for an Azure phoneme (any case; "hh" = "h"). */
export function guideEntry(phoneme: string): GuideEntry | undefined {
  const k = phoneme.toLowerCase();
  return GUIDE[k === "hh" ? "h" : k];
}

/** The minimal-pair drills (lib/minimal-pairs.ts CONTRASTS) that train this sound. */
export function contrastsFor<C extends { id: string; a: { phoneme: string }; b: { phoneme: string } }>(phoneme: string, contrasts: C[]): C[] {
  const k = phoneme.toLowerCase() === "hh" ? "h" : phoneme.toLowerCase();
  return contrasts.filter((c) => c.a.phoneme === k || c.b.phoneme === k);
}

// Spellings learners type for a sound ("th" is both /θ/ and /ð/).
// Single vowel letters stand for several sounds: show the likely ones ("a": cat, day, father, about).
const SPELLINGS: Record<string, string[]> = {
  th: ["th", "dh"], ee: ["iy"], oo: ["uw", "uh"], j: ["jh"], ch: ["ch"], sh: ["sh"], ng: ["ng"], r: ["r", "er"],
  a: ["ae", "ey", "aa", "ax"], e: ["eh", "iy", "ax"], i: ["ih", "ay", "iy"], o: ["aa", "ow", "ao", "ah"], u: ["ah", "uw", "uh", "ax"],
};

/**
 * Sounds matching the query (case and slashes ignored): the IPA symbol, the Azure name or a usual
 * spelling; from 3 letters on also the example words that start with it.
 */
export function searchSounds(sounds: MouthSound[], query: string): MouthSound[] {
  const q = query.trim().toLowerCase().replace(/\//g, "");
  if (!q) return sounds;
  const names = new Set(SPELLINGS[q] ?? []);
  return sounds.filter(
    (s) =>
      s.ipa === q ||
      s.phoneme === q ||
      names.has(s.phoneme) ||
      (q.length > 1 && s.ipa.length > 1 && s.ipa.includes(q)) ||
      (q.length >= 3 && (guideEntry(s.phoneme)?.examples.some((w) => w.toLowerCase().startsWith(q)) ?? false)),
  );
}

/** The sounds of one group, in guide order. */
export function soundsInGroup(sounds: MouthSound[], group: SoundGroup): MouthSound[] {
  return sounds.filter((s) => s.group === group);
}
