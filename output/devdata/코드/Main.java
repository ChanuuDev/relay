package app;

import java.util.List;

public class Main {
    private static final int LIMIT = 10;

    public static void main(String[] args) {
        List<String> names = List.of("relay", "viewer");
        for (String name : names) {
            System.out.println("Hello, " + name + "!");
        }
    }
}
