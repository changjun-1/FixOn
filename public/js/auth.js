const socialMessages = {
    unavailable: "이 소셜 로그인은 아직 준비 중입니다. 아이디로 로그인해 주세요.",
    cancelled: "소셜 로그인이 취소되었습니다.",
    invalid: "로그인 요청이 만료되었거나 유효하지 않습니다. 다시 시도해 주세요.",
    failed: "소셜 로그인에 실패했습니다. 잠시 후 다시 시도해 주세요.",
};
const socialError = new URLSearchParams(location.search).get("social");
if (Object.hasOwn(socialMessages, socialError)) FixOn.notice(socialMessages[socialError], true);
