import 'dart:convert';
import 'dart:io';
import 'package:edu_platform/data/tahdir_sources.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('lesson Q&A + sources, with or without lesson packs', () async {
    final out = <String, dynamic>{};
    final idx = jsonDecode(await rootBundle.loadString('assets/tahdir_questions/index.json')) as Map;
    final books = (idx['books'] as List).map((e) => e.toString()).toList();
    var n = 0;
    for (final b in books) {
      Map? bank;
      try { bank = jsonDecode(await rootBundle.loadString('assets/tahdir_questions/$b.json')) as Map; } catch (_) { continue; }
      final lessons = (bank['lessons'] as Map?) ?? {};
      for (final k in lessons.keys) {
        final ks = int.tryParse(k.toString());
        if (ks == null) continue;
        try {
          final qs = await tahdirLessonQaQuestions(b, ks);
          out['Q|$b|$ks'] = [qs.length, qs.map((q) => q.reason ?? '').join('').length, qs.map((q) => q.prompt).join('|').hashCode];
        } catch (e) { out['Q|$b|$ks'] = 'ERR'; }
        n++;
      }
    }
    for (final b in tahdirSourceBooks.take(60)) {
      try {
        final m = await tahdirEnsureSourceBook(b);
        out['S|$b'] = m.length;
      } catch (e) { out['S|$b'] = 'ERR'; }
    }
    File(Platform.environment['OUT']!).writeAsStringSync(jsonEncode(out));
    // ignore: avoid_print
    print('PACKTEST lessons=$n keys=${out.length} errs=${out.values.where((v) => v == 'ERR').length}');
  }, timeout: const Timeout(Duration(minutes: 20)));
}
