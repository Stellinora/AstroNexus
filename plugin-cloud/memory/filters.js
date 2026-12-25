/**
 * Knowledge capture guards shared by automatic fact capture (pipeline) and explicit
 * memory_remember writes. They stop conversational noise — questions and phatic
 * acknowledgements — from becoming durable "facts" about the user.
 */

/** Explicit memory writes must stay concise; longer text is rejected, never truncated. */
export const MAX_MEMORY_TEXT_CHARS = 2000;

const QUESTION_END = /[?？]\s*$/;
const QUESTION_PARTICLE_END = /(?:吗|呢|嘛|么)[\s。.!！~～]*$/;
const INTERROGATIVE =
  /(?:是否|能否|可否|能不能|可不可以|是不是|有没有|要不要|会不会|该不该|为什么|为何|怎么|怎样|如何|什么|哪些|哪个|哪里|谁|多久|多少)/;
/**
 * Explicit "store this knowledge" framing. A declarative note such as
 * "记住：用户不知道如何配置端口" is still a fact even though it contains an interrogative
 * word; a real question is rejected by the terminal `?` / particle rules first.
 */
const FACT_FRAMING =
  /^(?:记住|记下|记录|保存|备注|备忘|事实|用户偏好|我的偏好|偏好|决定|结论|注意)/;

/** True for questions/requests phrased as questions; false for ordinary declarative facts. */
export function isQuestionLike(text) {
  const value = String(text ?? "").trim();
  if (value === "") return false;
  if (QUESTION_END.test(value) || QUESTION_PARTICLE_END.test(value)) return true;
  if (!INTERROGATIVE.test(value)) return false;
  return !FACT_FRAMING.test(value);
}

const SMALL_TALK =
  /^(?:(?:好的?|好滴|行吧?|可以(?:的)?|没问题|嗯+|哦+|谢谢|感谢|多谢|继续|收到|明白(?:了)?|了解(?:了)?|是的|对的?|ok|okay|yes|thanks?|thankyou|thx|gotit|continue|sure|cool|nice|吧|啊|呀|啦|哈|了)+)$/i;

function normalizeChatter(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/[\s，。,.!！?？、~～…;；:："'“”‘’()（）[\]【】]/g, "");
}

/**
 * True for pure acknowledgements/greetings such as "好的谢谢继续" or "ok". Matching is on the
 * whole normalized text, so a substantive statement that merely starts with "好的" is kept.
 */
export function isSmallTalk(text) {
  const value = normalizeChatter(text);
  if (value === "") return true;
  return SMALL_TALK.test(value);
}
