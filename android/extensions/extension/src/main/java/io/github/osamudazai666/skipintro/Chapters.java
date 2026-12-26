package io.github.osamudazai666.skipintro;

import java.util.ArrayList;
import java.util.List;
import java.util.TreeSet;

/**
 * Uses the chapters of a Matroska file to correct times from TheIntroDB.
 * Same rules as parseMkvChapters() and alignToChapters() in skip-intro.plugin.js.
 */
final class Chapters {
    /** Matroska chapters sit before the first video data. */
    private static final int HEAD_BYTES = 512 * 1024;

    private Chapters() {
    }

    /** Chapter start times in seconds; empty when the file has none or cannot be read. */
    static List<Double> fetch(String url) {
        if (url == null || !url.startsWith("http")) return new ArrayList<>();
        try {
            byte[] head = Http.head(url, HEAD_BYTES, 10000);
            return head == null ? new ArrayList<>() : parse(head);
        } catch (Exception e) {
            // Not logged with its message: that can hold the private address of the stream.
            android.util.Log.w(SkipIntro.TAG, "no chapters: " + e.getClass().getSimpleName());
            return new ArrayList<>();
        }
    }

    static List<Double> parse(byte[] b) {
        TreeSet<Double> starts = new TreeSet<>();
        if (b.length > 4 && number(b, 0, 4) == 0x1a45dfa3L) walk(b, 0, b.length, starts);
        return new ArrayList<>(starts);
    }

    private static void walk(byte[] b, int pos, int end, TreeSet<Double> starts) {
        while (pos < end) {
            int idLen = Integer.numberOfLeadingZeros(b[pos] & 0xff) - 23;
            if (idLen > 4 || pos + idLen >= end) return;
            long id = number(b, pos, idLen);
            pos += idLen;
            int sizeLen = Integer.numberOfLeadingZeros(b[pos] & 0xff) - 23;
            if (sizeLen > 8 || pos + sizeLen > end) return;
            long size = number(b, pos, sizeLen) & ((1L << (7 * sizeLen)) - 1);
            pos += sizeLen;
            if (id == 0x1f43b675L) return; // Cluster: video data starts here
            int next = (int) Math.min(end, pos + size);
            // Segment, Chapters, EditionEntry, ChapterAtom
            if (id == 0x18538067L || id == 0x1043a770L || id == 0x45b9L || id == 0xb6L) walk(b, pos, next, starts);
            else if (id == 0x91L && size <= 8 && pos + size <= end) starts.add(number(b, pos, (int) size) / 1e9); // ChapterTimeStart
            pos = next;
        }
    }

    private static long number(byte[] b, int pos, int len) {
        long n = 0;
        for (int i = 0; i < len; i++) n = n << 8 | b[pos + i] & 0xff;
        return n;
    }

    /**
     * TheIntroDB times often describe the streaming release. Disc releases can open with a
     * "previously on" recap that the streaming release lacks, so everything after it is late.
     * The file's chapters reveal that: the first one is the recap, and the credits chapter comes
     * later than the listed credits by about the same amount. Nothing moves unless both agree.
     */
    static List<Lookup.Segment> align(List<Lookup.Segment> list, List<Double> chapters, double duration) {
        if (chapters.size() < 2) return list;
        List<Lookup.Segment> out = new ArrayList<>(list);

        double recap = chapters.get(1);
        Lookup.Segment credits = best(list, "outro", duration);
        if (recap >= 20 && recap <= 75 && credits != null && near(chapters, credits.start, 5) == null) {
            Double outroStart = near(chapters, credits.start + recap - 5, 6);
            if (outroStart != null) {
                for (int i = 0; i < out.size(); i++) {
                    Lookup.Segment s = out.get(i);
                    if (!s.isPlausible(duration)) continue;
                    double shift = 0;
                    if (s.isLate()) {
                        shift = outroStart - credits.start;
                    } else if (s.type.equals("intro") && near(chapters, s.end, 5) == null) {
                        Double end = near(chapters, s.end + recap - 5, 6);
                        if (end != null) shift = end - s.end;
                    }
                    double end = s.end >= duration - 3 ? s.end : s.end + shift;
                    out.set(i, new Lookup.Segment(s.type, s.start + shift, end, s.source, s.votes));
                }
            }
        }

        // An intro at the very start is sometimes filed as "credits". Use it when a chapter has the same length.
        if (best(list, "intro", duration) == null) {
            for (Lookup.Segment s : list) {
                if (!s.type.equals("outro") || s.start >= 1 || s.end < 30 || s.end > 150) continue;
                for (int i = 0; i < 2 && i + 1 < chapters.size(); i++) {
                    double from = chapters.get(i), to = chapters.get(i + 1);
                    if (Math.abs(to - from - s.end) > 6) continue;
                    out.add(new Lookup.Segment("intro", from, to, s.source, s.votes));
                    break;
                }
                break;
            }
        }
        return out;
    }

    private static Lookup.Segment best(List<Lookup.Segment> list, String type, double duration) {
        Lookup.Segment best = null;
        for (Lookup.Segment s : list) {
            if (s.type.equals(type) && s.isPlausible(duration) && (best == null || s.votes > best.votes)) best = s;
        }
        return best;
    }

    private static Double near(List<Double> chapters, double t, double tolerance) {
        for (double c : chapters) if (Math.abs(c - t) <= tolerance) return c;
        return null;
    }
}
