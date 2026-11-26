package org.akbal.sidecar;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.io.BufferedReader;
import java.io.FileDescriptor;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.Lock;
import java.util.concurrent.locks.ReentrantLock;
import java.util.logging.Logger;

/**
 * Line-delimited JSON-RPC over stdin/stdout.
 * <pre>
 * request:  {"id": 1, "method": "browse", "params": {...}}
 * response: {"id": 1, "result": ...} | {"id": 1, "error": {...}}
 * </pre>
 * stdout is reserved for responses; anything else the MQ client prints goes to stderr.
 */
public final class Main {

    static final ObjectMapper JSON = new ObjectMapper();
    private static final Logger LOG = Logger.getLogger(Main.class.getName());

    private Main() {
    }

    public static void main(String[] args) throws Exception {
        PrintStream out = new PrintStream(new FileOutputStream(FileDescriptor.out), true, StandardCharsets.UTF_8);
        // Whatever else writes to System.out (the MQ client does) goes to stderr instead.
        System.setOut(new PrintStream(new FileOutputStream(FileDescriptor.err), true, StandardCharsets.UTF_8));

        // Use JSSE cipher suite names (TLS_AES_256_GCM_SHA384) instead of IBM JRE mappings.
        System.setProperty("com.ibm.mq.cfg.useIBMCipherMappings", "false");

        serve(new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8)), out,
                new MqOps(new ConnectionPool()));
    }

    /** Answers requests from `in` until it closes, each on its own virtual thread, then closes all connections. */
    static void serve(BufferedReader in, PrintStream out, MqOps ops) throws IOException, InterruptedException {
        // A lock rather than `synchronized`, which would pin the virtual threads to their carriers.
        Lock outLock = new ReentrantLock();
        try (ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor()) {
            out.println("{\"ready\":true}");

            String line;
            while ((line = in.readLine()) != null) {
                JsonNode req = parse(line);
                if (req == null) {
                    continue;
                }
                executor.submit(() -> {
                    String text = respond(ops, req);
                    outLock.lock();
                    try {
                        out.println(text);
                    } finally {
                        outLock.unlock();
                    }
                });
            }

            executor.shutdown();
            executor.awaitTermination(5, TimeUnit.SECONDS);
            // Closing the connections also fails any request still waiting on MQ, so close() below returns.
            ops.shutdown();
        }
    }

    /** The request on one line, or null for a blank line or one that is not JSON (logged and skipped). */
    static JsonNode parse(String line) {
        if (line.isBlank()) {
            return null;
        }
        try {
            return JSON.readTree(line);
        } catch (IOException e) {
            LOG.warning(() -> "sidecar: invalid request: " + e.getMessage());
            return null;
        }
    }

    static String respond(MqOps ops, JsonNode req) {
        ObjectNode res = JSON.createObjectNode();
        res.set("id", req.get("id"));
        try {
            Object result = ops.dispatch(req.path("method").asText(), req.path("params"));
            res.set("result", JSON.valueToTree(result));
        } catch (Exception | LinkageError t) {
            // A missing MQ class (LinkageError) is reported like any failure, so the UI is not left waiting.
            res.set("error", JSON.valueToTree(Errors.toError(t)));
        }
        try {
            return JSON.writeValueAsString(res);
        } catch (Exception e) {
            return "{\"id\":" + req.get("id") + ",\"error\":{\"code\":0,\"name\":\"SERIALIZATION\",\"message\":\"Response could not be serialized\"}}";
        }
    }
}
