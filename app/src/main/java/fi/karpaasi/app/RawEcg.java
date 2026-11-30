package fi.karpaasi.app;

import java.io.*;
import java.nio.ByteBuffer;

/** Big-endian packet frames. A short final frame after an interruption is explicitly reported. */
final class RawEcg implements Closeable {
    static final long SESSION_LIMIT = 64L * 1024 * 1024, TOTAL_LIMIT = 256L * 1024 * 1024;
    private static final int MAX_SAMPLES = 8192, HEADER = 24;
    private final File file;
    private final FileOutputStream out;
    private final long limit;
    private long bytes;
    RawEcg(File file) throws IOException {
        this.file = file;
        File[] others = file.getParentFile().listFiles((dir,name) -> name.startsWith("ecg-") && name.endsWith(".bin"));
        if (others == null) throw new IOException("ECG storage unavailable");
        long prior = 0;
        for (File f: others) if (!f.equals(file)) prior += f.length();
        limit = Math.min(SESSION_LIMIT, TOTAL_LIMIT - prior);
        bytes = file.length();
        out = new FileOutputStream(file,true);
    }
    void append(int segment,long wall,long mono,long[] ns,int[] uv) throws IOException {
        if (ns.length==0) return;
        if (ns.length != uv.length || ns.length > MAX_SAMPLES) throw new IOException("Invalid ECG frame");
        int size = HEADER + 12 * ns.length;
        if (bytes + size > limit || file.getUsableSpace() < 16L * 1024 * 1024)
            throw new IOException("ECG storage limit reached");
        ByteBuffer frame = ByteBuffer.allocate(size);
        frame.putInt(ns.length).putInt(segment).putLong(wall).putLong(mono);
        for (int i=0; i<ns.length; i++) frame.putLong(ns[i]).putInt(uv[i]);
        out.write(frame.array());
        bytes += size;
    }
    void sync() throws IOException { out.getFD().sync(); }
    @Override public void close() throws IOException { out.close(); }
    static long repairTail(File file) throws IOException {
        if (!file.isFile()) return 0;
        try (RandomAccessFile raw = new RandomAccessFile(file,"rw")) {
            long pos=0, size=raw.length();
            while (size-pos>=HEADER) {
                raw.seek(pos);
                int n=raw.readInt();
                if (n<=0 || n>MAX_SAMPLES || pos+HEADER+12L*n>size) break;
                pos+=HEADER+12L*n;
            }
            if (pos!=size) raw.setLength(pos);
            return size-pos;
        }
    }
    static void export(File file, Writer writer) throws IOException {
        if (!file.isFile() || file.length()==0) throw new IOException("No ECG recording");
        writer.write("schema_version,segment,host_receive_utc_ms,host_receive_elapsed_ms,polar_timestamp_ns_since_2000,sample_uv\n");
        try (DataInputStream in = new DataInputStream(new BufferedInputStream(new FileInputStream(file)))) {
            long consumed = 0;
            while (consumed < file.length()) {
                int n=in.readInt(),segment=in.readInt();
                long wall=in.readLong(),mono=in.readLong();
                if (n <= 0 || n > MAX_SAMPLES) throw new IOException("Invalid ECG packet");
                String prefix = "1,"+segment+","+wall+","+mono+",";
                for (int i=0; i<n; i++) writer.write(prefix+in.readLong()+","+in.readInt()+"\n");
                consumed+=HEADER+12L*n;
            }
        }
    }
}
