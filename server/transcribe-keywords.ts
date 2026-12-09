// Vocabulary hints for the caller's speech, shared by both call flows (pipeline
// speech-to-text in server/handlers.ts, and the realtime session's input transcription).
// Words the transcription model should expect (Egyptian phrasing, menu items, areas).
// Passed as `keywords` rather than a long free-text prompt: a prompt full of menu words
// biases the model into writing those words even when the caller didn't say them.
export const TRANSCRIBE_KEYWORDS = [
  'عايز', 'عايزة', 'كشري', 'فول', 'طعمية', 'شاورما فراخ', 'شاورما لحمة', 'فطير مشلتت', 'فطير حلو',
  'بيبسي', 'مية', 'ليمون نعناع', 'رز بلبن', 'صغير', 'وسط', 'كبير', 'سوبر', 'من غير بصل',
  'توصيل', 'تيك أواي', 'كاش', 'فيزا', 'مدينة نصر', 'المعادي', 'الدقي', 'رقم الموبايل',
  'صفر', 'واحد', 'اتنين', 'تلاتة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'تمانية', 'تسعة',
  // Callers group phone digits in pairs ("خمسة وتلاتين") and say the prefix "صفر مية وعشرة".
  'عشرة', 'حداشر', 'اتناشر', 'تلتاشر', 'أربعتاشر', 'خمستاشر', 'ستاشر', 'سبعتاشر', 'تمنتاشر', 'تسعتاشر',
  'عشرين', 'تلاتين', 'أربعين', 'خمسين', 'ستين', 'سبعين', 'تمانين', 'تسعين', 'مية', 'ميتين',
];

// The same idea for the English burger restaurant: menu words, areas, order words.
export const TRANSCRIBE_KEYWORDS_EN = [
  'smash burger', 'cheese smash', 'BBQ beef bacon', 'crispy chicken', 'veggie burger', 'single', 'double',
  'fries', 'cheese fries', 'onion rings', 'nuggets', 'milkshake', 'vanilla', 'chocolate', 'strawberry',
  'soft drink', 'brownie', 'delivery', 'pickup', 'cash', 'card', 'mobile number',
  'Nasr City', 'Heliopolis', 'Maadi', 'Dokki', 'Mohandessin', 'Zamalek', 'Downtown', 'New Cairo',
];

export const transcribeKeywords = (lang: 'ar' | 'en') => (lang === 'en' ? TRANSCRIBE_KEYWORDS_EN : TRANSCRIBE_KEYWORDS);
